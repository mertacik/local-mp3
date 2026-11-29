"use strict";

const byId = (id) => document.getElementById(id);
const input = byId("file-input");
const dropZone = byId("drop-zone");
const convert = byId("convert");
const cancel = byId("cancel");
const download = byId("download");
const progress = byId("progress");
const notice = byId("notice");
const status = byId("status");
const progressLabel = byId("progress-label");

const stages = {
  empty: byId("empty-state"),
  selected: byId("selected-state"),
  ready: byId("ready-state"),
  working: byId("working-state"),
  done: byId("download-state"),
};

const errors = {
  1: "Bu MP4 dosyası okunamadı. Dosyayı kontrol et veya başka bir MP4 seç.",
  2: "Bu MP4 dosyasında ses parçası yok.",
  3: "Bu MP4 dosyasındaki ses biçimi desteklenmiyor.",
  4: "Dönüştürme tamamlanamadı. Dosyayı kontrol edip tekrar dene.",
  5: "Ses parçasında dönüştürülebilecek ses yok.",
  read: "Tarayıcı dosyayı okuyamadı. Dosyayı yeniden seçip tekrar dene.",
  engine: "Dönüştürme motoru başlatılamadı. Güncel bir tarayıcıyla tekrar dene.",
};

let file;
let job;
let downloadUrl;

function setStage(stage) {
  stages.empty.hidden = stage !== "empty";
  stages.selected.hidden = stage === "empty";
  stages.ready.hidden = stage !== "ready";
  stages.working.hidden = stage !== "working";
  stages.done.hidden = stage !== "done";
}

function clearDownload() {
  download.removeAttribute("href");
  download.removeAttribute("download");
  if (downloadUrl) {
    URL.revokeObjectURL(downloadUrl);
    downloadUrl = undefined;
  }
}

function stopJob() {
  if (!job) return;
  job.worker.terminate();
  URL.revokeObjectURL(job.url);
  job = undefined;
}

function formatSize(bytes) {
  const units = ["B", "KB", "MB", "GB", "TB"];
  const unit = Math.min(units.length - 1, Math.floor(Math.log10(bytes) / 3));
  const value = new Intl.NumberFormat("tr-TR", { maximumFractionDigits: 1 })
    .format(bytes / 1000 ** unit);
  return `${value} ${units[unit]}`;
}

function selectFile(files) {
  if (job || !files.length) return;
  if (files.length !== 1) {
    notice.textContent = "Bir seferde bir MP4 dosyası seç.";
    return;
  }

  const candidate = files[0];
  if (!/\.mp4$/i.test(candidate.name) && candidate.type !== "video/mp4") {
    notice.textContent = "MP4 biçiminde bir dosya seç.";
    return;
  }
  if (!candidate.size) {
    notice.textContent = "Bu dosya boş. Başka bir MP4 seç.";
    return;
  }

  clearDownload();
  file = candidate;
  byId("file-name").textContent = file.name;
  byId("file-name").title = file.name;
  byId("file-size").textContent = formatSize(file.size);
  notice.textContent = "";
  status.textContent = "";
  setStage("ready");
  convert.focus({ preventScroll: true });
}

function conversionFailed(code) {
  stopJob();
  notice.textContent = errors[code] ?? errors[4];
  status.textContent = "";
  setStage("ready");
  convert.focus({ preventScroll: true });
}

function startConversion() {
  if (!file || job) return;

  clearDownload();
  notice.textContent = "";
  status.textContent = "Ses ayrılıyor.";
  progressLabel.textContent = "Ses ayrılıyor…";
  progress.removeAttribute("value");
  setStage("working");
  cancel.focus({ preventScroll: true });

  let url;
  try {
    const source = byId("worker-source").textContent;
    url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
    const worker = new Worker(url);
    job = { worker, url, chunks: [] };
    worker.onmessage = async ({ data }) => {
      if (job?.worker !== worker) return;
      if (data.type === "read") {
        // Read through the page so the File stays accessible on file:// origins.
        let bytes;
        try {
          bytes = await file.slice(data.offset, data.offset + data.length).arrayBuffer();
        } catch {
          if (job?.worker === worker) worker.postMessage(null);
          return;
        }
        if (job?.worker === worker) worker.postMessage(bytes, [bytes]);
      } else if (data.type === "progress") {
        progress.value = data.percent;
        progressLabel.textContent = `Ses ayrılıyor… %${data.percent}`;
      } else if (data.type === "chunk") {
        job.chunks.push(new Blob([data.bytes]));
      } else if (data.type === "done") {
        let audio = new Blob(job.chunks, { type: "audio/mpeg" });
        if (data.header) {
          audio = new Blob([data.header, audio.slice(data.header.byteLength)], { type: "audio/mpeg" });
        }
        stopJob();
        downloadUrl = URL.createObjectURL(audio);
        download.href = downloadUrl;
        const name = file.name.replace(/\.mp4$/i, "");
        download.download = `${name || "ses"}.mp3`;
        status.textContent = "MP3 hazır.";
        setStage("done");
        download.focus({ preventScroll: true });
      } else {
        conversionFailed(data.code);
      }
    };
    worker.onerror = (event) => {
      event.preventDefault();
      if (job?.worker === worker) conversionFailed("engine");
    };
    worker.postMessage({ size: file.size, binary: byId("engine-binary").textContent });
  } catch {
    if (!job && url) URL.revokeObjectURL(url);
    conversionFailed("engine");
  }
}

for (const id of ["pick-file", "replace-file", "next-file"]) {
  byId(id).addEventListener("click", () => input.click());
}
input.addEventListener("change", () => {
  selectFile(input.files);
  input.value = "";
});
convert.addEventListener("click", startConversion);
cancel.addEventListener("click", () => {
  stopJob();
  status.textContent = "Dönüştürme iptal edildi.";
  setStage("ready");
  convert.focus({ preventScroll: true });
});

document.addEventListener("dragover", (event) => {
  if (!event.dataTransfer.types.includes("Files")) return;
  event.preventDefault();
  const canDrop = !job && dropZone.contains(event.target);
  event.dataTransfer.dropEffect = canDrop ? "copy" : "none";
  dropZone.classList.toggle("dragging", canDrop);
});
document.addEventListener("dragleave", (event) => {
  if (!dropZone.contains(event.relatedTarget)) dropZone.classList.remove("dragging");
});
document.addEventListener("drop", (event) => {
  if (!event.dataTransfer.types.includes("Files")) return;
  event.preventDefault();
  dropZone.classList.remove("dragging");
  if (dropZone.contains(event.target)) selectFile(event.dataTransfer.files);
});
