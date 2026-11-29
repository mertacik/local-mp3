# Ses Ayır

MP4 videodan ilk ses parçasını çıkarıp 192 kb/sn MP3 olarak kaydeden çevrimdışı tarayıcı aracı.

## Kullanım

1. Bu depoyu GitHub’da **Code → Download ZIP** ile indir ve arşivi aç.
2. `index.html` dosyasını güncel bir tarayıcıda aç.
3. MP4 dosyanı seç veya kutuya sürükle, **MP3’e dönüştür** düğmesine bas ve MP3’ü indir.

Sesi bulunmayan veya desteklenmeyen dosyalar için uygulama açıklama gösterir. Çok kanallı ses stereo olarak kaydedilir.

## Gizlilik

Arayüz, yazı tipleri ve dönüştürme motoru tek HTML dosyasının içinde gelir. Tarayıcı, seçilen MP4’ü parça parça okur ve bir Web Worker’da dönüştürür. MP3, tarayıcının ürettiği geçici bir indirme bağlantısından alınır. Uygulama dosya yüklemez ve analiz verisi toplamaz. İçerik güvenliği politikası uygulama kodunun ağ isteklerini engeller. Çevrimiçi sürümde barındırma sağlayıcısı, sayfayı sunmak için HTTPS isteğini işler.

## Kaynak koddan derleme

Arayüz kaynakları `src/` altında. Değişikliklerden sonra `node scripts/build.mjs` ile `index.html` dosyasını yeniden üret. Depoda hazır bulunan WebAssembly motorunu kullanır.

Newsreader ve Instrument Sans yazı tiplerinin dosyaları ve SIL Open Font License metinleri [src/fonts/](src/fonts/) dizinindedir.

Motoru yeniden derlemek için Emscripten SDK 4.0.23’ü etkinleştir ve `./scripts/build-engine.sh` çalıştır. Ardından `node scripts/build.mjs` ile motoru HTML’ye göm. Derleme, `engine/sources/` dizinindeki sabitlenmiş kaynakları kullanır.

Dönüştürme motoru [FFmpeg 8.1.3](https://ffmpeg.org/) ve [LAME 3.100](https://lame.sourceforge.io/) kullanır. Bu iki kütüphanenin LGPL lisans metinleri ve derlenen sürümlerin kaynak arşivleri [engine/](engine/) dizinindedir.
