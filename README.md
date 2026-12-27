# Ders Avı (v2)

Ders notlarını oyunlu çalışma destelerine dönüştüren modüler PWA çalışma platformu. Çizgili defter estetiğini, mor canavar maskotunu, Türkçe arayüzü, açık/koyu temayı, **Okuma modu**nu (`data-calm`) ve `1–4` klavye kısayollarını koruyarak **IndexedDB**, **PDF sayfa aralığı / OCR**, **Sınav Simülasyonu**, **Canavar Savaşı v2**, **Macera Haritası v2**, **Ustalık Paneli** ve **Pomodoro / Sprint** sayacını ekler.

## Mimari (v2 Modüler Yapı)

- `index.html` — Semantik uygulama kabuğu
- `styles/base.css` — Tema, çizgili defter estetiği, formlar, mobil taban ve `data-calm` yüksek kontrast stilleri
- `styles/modes.css` — Oyun modları, kalkan/Faz 2, macera/kavram haritaları, Leitner kutuları ve ustalık paneli stilleri
- `js/state.js` — Ortak durum, güvenli zamanlayıcılar (`setSafeInterval` / `setSafeTimeout`), `AbortController` yaşam döngüsü ve hatırlama tahmini
- `js/db.js` — IndexedDB (`ders-avi-v2` v2: `kv`, `notes`, `sets`, `chunks`, `sessions`) + `localStorage`/bellek yedek katmanı, v1→v2 geçişi, etiketli/sabitlenen not kütüphanesi, oturum günlüğü, Yedek v2 (birleştirme/üzerine yazma + önizleme) ve JSON/Markdown/CSV (UTF-8 BOM) dışa aktarma
- `js/sr.js` — Aralıklı tekrar (Leitner), konu ustalığı, unutulma riski tespiti ve kavram görülme durumu
- `js/audio.js` — Web Audio API dokunsal ses efektleri (`data-calm` ve `prefers-reduced-motion` uyumlu)
- `js/ai.js` — Düzen-duyarlı PDF çıkarıcı, sayfa aralığı seçimi, isteğe bağlı kanvas OCR (sayfa başına en-boy korumalı ve 8 sayfa sınırlı), Gemini/Claude istemcisi (geri çekilme/retry, `responseSchema`, JSON onarım + `salvage`), `resetAI()` ve çoklu soru türü doğrulaması (`mcq`, `tf`, `cloze`, `order`)
- `js/games.js` — Canavar Savaşı v2 (kalkan, Faz 2, boss uyarısı, seri çarpanı), Sınav Simülasyonu + Zayıf Halka Paketi, Macera v2 (tooltip, sis, yadigâr, rozet), Bilgi Kartları v2 (Leitner 5 kutu), Eşleştirme v2, Yıldırım, Kavram Haritası, Açık Uçlu, Öğretmen, Özet ve Konu Raporu
- `js/ui.js` — Kütüphane v2 (arama/etiket/sabitleme/dışa aktarma), ders klasörleri, Yapay Zekâ ayarları ve Yedek v2 arayüzü
- `js/analytics.js` — Konu Ustalık Paneli (KPI kartları, tıklanabilir ısı haritası, SVG ustalık çubukları, oturum trend grafiği, unutulma riski uyarıları), kalıcı Pomodoro/Sprint sayacı (`aria-live` destekli) ve Sistem tanılama paneli
- `js/app.js` — Başlatma, dosya içe aktarma, klavye kısayolları (`1–4`, `Space`/`Enter`, `E`/`K`/`B`, `Esc`) ve Service Worker kaydı
- `server.js` — Sıfır bağımlılıklı Windows yerel proxy sunucusu (`127.0.0.1:4173`, katı `STATIC_FILES` listesi, loopback `Host` kontrolü ve anahtar redaksiyonu)
- `manifest.webmanifest` — PWA tanımı (`any` + `maskable` ikonlar, `orientation: any`, göreli `./` yolları)
- `sw.js` — Çevrimdışı PWA önbelleği (`ders-avi-v11`, `/api/` önbellek dışı, çevrimdışı `./index.html` yedeği)

## PC'de Masaüstü Uygulaması Olarak Çalıştırma (Windows)

Google AI Studio'nun servis hesabına bağlı (`Bound account`) Gemini API anahtarlarını CORS ve HTTP referrer kısıtlaması olmadan kullanmak için:

1. [`Ders_Avi.vbs`](Ders_Avi.vbs) (veya `Ders_Avi_Baslat.cmd`) dosyasına çift tıklayın. Arka planda konsol penceresi olmadan `http://127.0.0.1:4173` açılır ve uygulama ayrı pencerede başlar.
2. İlk açılışta **Yapay zekâ ayarı (Gemini API — isteğe bağlı)** bölümüne anahtarınızı yapıştırıp **Anahtarı kaydet** ve **Bağlantıyı test et** butonlarına basın *(varsayılan model `gemini-3.5-flash-lite`; isteğe bağlı `.env.example` → `.env` olarak da verilebilir)*.
3. Arka plan sunucusunu kapatmak için `Ders_Avi_Kapat.cmd` dosyasını çalıştırın.

## GitHub Pages (PWA)

- **Canlı Adres:** https://muhammetonurtelli.github.io/ders-avi/
- **Android (Chrome):** Menü → **Ana ekrana ekle / Uygulamayı yükle**
- **PC (Chrome / Edge):** Adres çubuğundaki yükleme simgesi

## v1 → v2 Veri Geçişi

Uygulama açılışında mevcut `localStorage` anahtarları (`xp`, `streak`, `folder`, `folders`, `lib*`, `wrong*`, `sr*`, `stats*`, `set:*`) otomatik olarak **IndexedDB** katmanına aktarılır. İsterseniz **Sistem tanılama** bölümündeki **Eski (v1) verileri aktar** butonuyla geçişi tekrar çalıştırabilirsiniz. API anahtarı (`gemini_api_key`) ve model seçimi asla yedeğe veya veritabanına dahil edilmez.
