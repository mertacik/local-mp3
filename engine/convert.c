#include <errno.h>
#include <limits.h>
#include <stdint.h>
#include <stdio.h>

#include <emscripten.h>
#include <lame.h>
#include <libavcodec/avcodec.h>
#include <libavformat/avformat.h>
#include <libavutil/mem.h>
#include <libswresample/swresample.h>

enum Result { OK, BAD_MP4, NO_AUDIO, UNSUPPORTED_AUDIO, CONVERSION_FAILED, EMPTY_AUDIO };

typedef struct {
    int64_t size;
    int64_t position;
} Input;

typedef struct {
    lame_t lame;
    SwrContext *resampler;
    AVFrame *pcm;
    uint8_t *mp3;
    unsigned int mp3_size;
    int rate;
    int channels;
    int has_samples;
} Encoder;

EM_ASYNC_JS(int, read_input, (double offset, uint8_t *target, int size), {
    const bytes = await Module['readInput'](offset, size);
    if (!bytes || bytes.byteLength !== size) return 0;
    HEAPU8.set(new Uint8Array(bytes), target);
    return 1;
});

EM_JS(void, write_output, (const uint8_t *data, int size), {
    Module['writeOutput'](HEAPU8.subarray(data, data + size));
});

EM_JS(void, write_header, (const uint8_t *data, int size), {
    Module['writeHeader'](HEAPU8.subarray(data, data + size));
});

EM_JS(void, report_progress, (double ratio), {
    Module['reportProgress'](ratio);
});

static int read_packet(void *opaque, uint8_t *buffer, int size)
{
    Input *input = opaque;
    int64_t remaining = input->size - input->position;
    if (remaining == 0)
        return AVERROR_EOF;

    if (remaining < size)
        size = (int)remaining;
    if (!read_input(input->position, buffer, size))
        return AVERROR(EIO);

    input->position += size;
    return size;
}

static int64_t seek_input(void *opaque, int64_t offset, int whence)
{
    Input *input = opaque;
    int64_t base;
    switch (whence & ~AVSEEK_FORCE) {
    case AVSEEK_SIZE: return input->size;
    case SEEK_SET: base = 0; break;
    case SEEK_CUR: base = input->position; break;
    case SEEK_END: base = input->size; break;
    default: return AVERROR(EINVAL);
    }

    if (offset < -base || offset > input->size - base)
        return AVERROR(EINVAL);

    input->position = base + offset;
    return input->position;
}

static int deny_external_input(AVFormatContext *format, AVIOContext **io,
                               const char *url, int flags, AVDictionary **options)
{
    return AVERROR(EACCES);
}

static int init_encoder(Encoder *encoder, const AVFrame *frame)
{
    if (frame->sample_rate <= 0 || frame->ch_layout.nb_channels <= 0)
        return -1;

    encoder->channels = frame->ch_layout.nb_channels == 1 ? 1 : 2;
    encoder->rate = frame->sample_rate;
    if (encoder->rate != 32000 && encoder->rate != 48000)
        encoder->rate = 44100;

    AVChannelLayout layout;
    av_channel_layout_default(&layout, encoder->channels);
    int result = swr_alloc_set_opts2(&encoder->resampler,
                                    &layout, AV_SAMPLE_FMT_FLTP, encoder->rate,
                                    &frame->ch_layout, frame->format, frame->sample_rate,
                                    0, NULL);
    av_channel_layout_uninit(&layout);
    if (result < 0 || swr_init(encoder->resampler) < 0)
        return -1;

    encoder->lame = lame_init();
    if (!encoder->lame)
        return -1;

    lame_set_num_channels(encoder->lame, encoder->channels);
    lame_set_mode(encoder->lame, encoder->channels == 1 ? MONO : JOINT_STEREO);
    lame_set_in_samplerate(encoder->lame, encoder->rate);
    lame_set_out_samplerate(encoder->lame, encoder->rate);
    lame_set_brate(encoder->lame, 192);
    lame_set_quality(encoder->lame, 3);
    lame_set_write_id3tag_automatic(encoder->lame, 0);
    return lame_init_params(encoder->lame);
}

static int encode_pcm(Encoder *encoder, const AVFrame *frame)
{
    if (!encoder->lame && init_encoder(encoder, frame) < 0)
        return -1;

    AVFrame *pcm = encoder->pcm;
    av_frame_unref(pcm);
    av_channel_layout_default(&pcm->ch_layout, encoder->channels);
    pcm->format = AV_SAMPLE_FMT_FLTP;
    pcm->sample_rate = encoder->rate;
    if (swr_convert_frame(encoder->resampler, pcm, frame) < 0)
        return -1;

    const int samples = pcm->nb_samples;
    if (samples == 0)
        return 0;
    if (samples > (INT_MAX - 7200) / 2)
        return -1;

    av_fast_malloc(&encoder->mp3, &encoder->mp3_size, 2 * samples + 7200);
    if (!encoder->mp3)
        return -1;

    const float *left = (const float *)pcm->data[0];
    const float *right = encoder->channels == 2 ? (const float *)pcm->data[1] : left;
    const int bytes = lame_encode_buffer_ieee_float(
        encoder->lame, left, right, samples, encoder->mp3, encoder->mp3_size);
    if (bytes < 0)
        return -1;

    encoder->has_samples = 1;
    if (bytes > 0)
        write_output(encoder->mp3, bytes);
    return 0;
}

static int decode_packet(AVCodecContext *decoder, const AVPacket *packet, AVFrame *frame,
                         Encoder *encoder, const AVStream *stream, double duration)
{
    if (avcodec_send_packet(decoder, packet) < 0)
        return -1;

    for (;;) {
        const int result = avcodec_receive_frame(decoder, frame);
        if (result == AVERROR(EAGAIN) || result == AVERROR_EOF)
            return 0;
        if (result < 0 || encode_pcm(encoder, frame) < 0)
            return -1;

        if (duration > 0 && frame->best_effort_timestamp != AV_NOPTS_VALUE) {
            const double start = stream->start_time == AV_NOPTS_VALUE ? 0 : stream->start_time;
            const double elapsed = (frame->best_effort_timestamp - start) * av_q2d(stream->time_base);
            report_progress(elapsed / duration);
        }
        av_frame_unref(frame);
    }
}

int convert(double file_size)
{
    const int buffer_size = 64 * 1024;
    Input input = { .size = (int64_t)file_size };
    Encoder encoder = { 0 };
    AVFormatContext *format = avformat_alloc_context();
    AVCodecContext *decoder = NULL;
    AVIOContext *io = NULL;
    AVPacket *packet = av_packet_alloc();
    AVFrame *frame = av_frame_alloc();
    encoder.pcm = av_frame_alloc();
    uint8_t *buffer = av_malloc(buffer_size);
    enum Result result = CONVERSION_FAILED;

    av_log_set_level(AV_LOG_QUIET);
    if (!format || !packet || !frame || !encoder.pcm || !buffer)
        goto cleanup;

    io = avio_alloc_context(buffer, buffer_size, 0, &input, read_packet, NULL, seek_input);
    if (!io)
        goto cleanup;
    buffer = NULL;

    format->pb = io;
    format->flags |= AVFMT_FLAG_CUSTOM_IO;
    format->io_open = deny_external_input;
    if (avformat_open_input(&format, NULL, av_find_input_format("mov"), NULL) < 0) {
        result = BAD_MP4;
        goto cleanup;
    }

    AVStream *stream = NULL;
    for (unsigned int index = 0; index < format->nb_streams; index++) {
        if (format->streams[index]->codecpar->codec_type == AVMEDIA_TYPE_AUDIO) {
            stream = format->streams[index];
            break;
        }
    }
    if (!stream) {
        result = NO_AUDIO;
        goto cleanup;
    }
    for (unsigned int index = 0; index < format->nb_streams; index++) {
        if (format->streams[index] != stream)
            format->streams[index]->discard = AVDISCARD_ALL;
    }

    const AVCodec *codec = avcodec_find_decoder(stream->codecpar->codec_id);
    if (!codec) {
        result = UNSUPPORTED_AUDIO;
        goto cleanup;
    }

    decoder = avcodec_alloc_context3(codec);
    if (!decoder || avcodec_parameters_to_context(decoder, stream->codecpar) < 0)
        goto cleanup;

    decoder->pkt_timebase = stream->time_base;
    if (avcodec_open2(decoder, codec, NULL) < 0)
        goto cleanup;

    const double duration = stream->duration > 0
        ? stream->duration * av_q2d(stream->time_base)
        : format->duration / (double)AV_TIME_BASE;

    int status;
    while ((status = av_read_frame(format, packet)) >= 0) {
        if (packet->stream_index == stream->index &&
            decode_packet(decoder, packet, frame, &encoder, stream, duration) < 0)
            goto cleanup;
        av_packet_unref(packet);
    }

    if (status != AVERROR_EOF || decode_packet(decoder, NULL, frame, &encoder, stream, duration) < 0)
        goto cleanup;

    if (!encoder.lame) {
        result = EMPTY_AUDIO;
        goto cleanup;
    }
    if (encode_pcm(&encoder, NULL) < 0)
        goto cleanup;
    if (!encoder.has_samples) {
        result = EMPTY_AUDIO;
        goto cleanup;
    }

    const int bytes = lame_encode_flush(encoder.lame, encoder.mp3, encoder.mp3_size);
    if (bytes < 0)
        goto cleanup;
    write_output(encoder.mp3, bytes);

    // LAME reserves the first frame for the duration and encoder delay.
    const size_t tag_size = lame_get_lametag_frame(encoder.lame, encoder.mp3, encoder.mp3_size);
    if (tag_size > encoder.mp3_size)
        goto cleanup;
    if (tag_size > 0)
        write_header(encoder.mp3, (int)tag_size);

    result = OK;

cleanup:
    if (encoder.lame)
        lame_close(encoder.lame);
    swr_free(&encoder.resampler);
    av_free(encoder.mp3);
    av_frame_free(&encoder.pcm);
    av_frame_free(&frame);
    av_packet_free(&packet);
    avcodec_free_context(&decoder);
    avformat_close_input(&format);
    if (io) {
        av_freep(&io->buffer);
        avio_context_free(&io);
    }
    av_free(buffer);
    return result;
}
