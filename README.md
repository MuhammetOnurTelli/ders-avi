# Ders Avı (v3)

Ders notlarını oyunlu çalışma destelerine dönüştüren modüler PWA çalışma platformu. Keskin **Obsidyen & Mor** koyu çalışma alanı estetiğini (isteğe bağlı temiz açık tema ve yüksek kontrastlı **Okuma modu** `data-calm` ile), mor canavar maskotunu, Türkçe arayüzü ve `1–4` klavye kısayollarını koruyarak **IndexedDB**, **PDF sayfa aralığı / OCR**, **Sınav Simülasyonu**, **Canavar Savaşı v2**, **Macera Haritası v2**, **Ustalık Paneli**, **Pomodoro / Sprint**, **Sınav Takvimi & Son 24 Saat**, **Feynman Modu (`tr-TR` sesle anlatma)**, **Kör Nokta Avcısı**, **Kod/Matematik + Sesli Oku (TTS)**, **Başarımlar & Canavar Koleksiyonu**, **Komut Paleti (`Ctrl+K`)**, **`.dersavi.json` deste paylaşımı** ve **yazdırılabilir çalışma kâğıdı** özelliklerini sunar.

## Mimari (v3 Modüler Yapı)

- `index.html` — Üst çubuk (ders seçici, sprint, `⌘K`, tema, `Okuma modu`, Ayarlar çekmecesi), 2 sütunlu Stüdyo görünümü, dikkat dağıtmayan Odak HUD + açılır Denetçi ve sağdan açılan Ayarlar çekmecesi
- `styles/base.css` — Sadeleştirilmiş **Obsidyen & Ametist** yüzey paleti (`#090b10` / `#11141d` / `#8b5cf6`, ince 1px saç teli kenarlıklar, dengeli boşluk ve 740px odak okuma sütunu), temiz açık tema, 4 kontrollü vurgu rengi, maskot çerçevesi, açılır ayarlar, çekmece, komut paleti ve yüksek kontrast `data-calm` geçersiz kılması
- `styles/modes.css` — Odak sahnesi, oyun modları, Sınav Takvimi, Feynman, Başarımlar, Canavar Koleksiyonu, Leitner kutuları ve ustalık paneli stilleri
- `styles/print.css` — `@media print` çalışma kâğıdı ve kesilebilir bilgi kartı stilleri
- `js/state.js` — Ortak durum, güvenli zamanlayıcılar (`setSafeInterval` / `setSafeTimeout`), görünüm temizleme (`registerViewCleanup` → TTS/STT iptali) ve `AbortController` yaşam döngüsü
- `js/db.js` — IndexedDB (`ders-avi-v2` v2: `kv`, `notes`, `sets`, `chunks`, `sessions`) + `localStorage`/bellek yedek katmanı, **ders bazlı kalıcı doküman kasası** (40 bölüm sınırı kaldırıldı, büyük PDF uyumlu, `Kota` hata yakalama, yeniden adlandırma, dersten derse taşıma, silme), v1→v2 geçişi, tam/hafif (ilerleme) Yedek v2 ve JSON/Markdown/CSV dışa aktarma
- `js/sr.js` — Aralıklı tekrar (Leitner), konu ustalığı, unutulma riski tespiti, kavram görülme durumu ve kavram karıştırma kaydı (`recordConfusion`)
- `js/audio.js` — Web Audio API dokunsal ses efektleri (`data-calm` ve `prefers-reduced-motion` uyumlu)
- `js/rich.js` — Çevrimdışı güvenli kod/matematik/vurgu oluşturucu (`renderRich`, `innerHTML` yok) ve Web Speech API TTS (`0.8x–1.5x`) + Türkçe (`tr-TR`) STT
- `js/ai.js` — Sınırlandırılmamış büyük PDF çıkarıcı (20 MB ve 300k/450k karakter kesintisi kaldırıldı, sayfa sayfa ana iş parçacığına nefes aldırarak okuma + `page.cleanup()`, `[Sayfa N]` işaretleri, tekrarlı üst/alt bilgi temizliği, sayfa aralığı, isteğe bağlı kanvas OCR), **birleşik ders havuzu (`rebuildCoursePool` + doküman/konu filtresi)**, **yalnızca yeni/eksik dokümanları artımlı tarama (`indexDocument` / `indexCourseDocuments`)**, **tüm şıkların açıklaması (`oe`)** + kaynak doküman/sayfa (`Veri_Yapilari.pdf · Sayfa 12`) şeması, `explainQuestionOptions`, `generateSimilarQuestion`, yakın kopya temizleme ve konu dengeleme
- `js/v3.js` — Sınav Takvimi, Son 24 Saat Hızlı Tekrar, Feynman Modu, Kör Nokta Avcısı, Başarımlar & Canavar Koleksiyonu, tema seçici, `.dersavi.json` deste paylaşımı/içe aktarma, yazdırma ve Komut Paleti (`Ctrl+K` / `Cmd+K`)
- `js/bank.js` — Soru Bankası Yöneticisi (arama, konu/yıldız filtresi, düzenle/sil/yıldızla, yapay zekâ olmadan manuel soru/kavram ekleme) ve notlar arası **Genel Ders Karması** sınavı
- `js/games.js` — Her cevaplanan soruda (doğru ya da yanlış) **şık kutusunun hemen altında anlık açıklama paneli (`renderAnswerExplainBox`)** — karar rozeti, neden doğru/yanlış, kaynak etiketi (`Not.pdf · Sayfa 12`), karıştırma-güvenli `oe` paneli (`E` kısayolu) ve eski sorularda tek tıkla **"✨ Diğer şıkları AI ile açıkla"**; Canavar Savaşı v3, Macera v3 (`meet` + `mystery`), Sınav Simülasyonu v3 (anlık açıklama + Soru Bazlı İnceleme), Bilgi Kartları v3, Eşleştirme v3, Yıldırım v3 (sonunda inceleme kartları), Kavram Haritası v3, Açık Uçlu v3 ve Öğretmen v3
- `js/ui.js` — Kütüphane v2 (**Seçim modu**, toplu **Hedef derse kopyala / taşı**, **+ Yeni ortak ders oluştur ve aktar** ve tüm derslerde arayan **Ortak Ders seçici penceresi**), Ders Panosu (özel simge, günlük hedef SVG halkası, Genel Ders Karması, Soru Bankası), Ayarlar çekmecesi ve Yedek v2 arayüzü
- `js/analytics.js` — Konu Ustalık Paneli (KPI kartları, tıklanabilir ısı haritası, SVG ustalık çubukları, oturum trend grafiği), kalıcı Pomodoro/Sprint sayacı ve Sistem tanılama paneli
- `js/app.js` — Başlatma, dosya içe aktarma, klavye kısayolları (`Ctrl+K`/`Cmd+K`, `1–4`, `Space`/`Enter`, `E` şık açıklamaları / sınav güveni, `K`/`B`, `Esc`) ve Service Worker kaydı
- `server.js` — Sıfır bağımlılıklı Windows yerel proxy sunucusu (`127.0.0.1:4173`, katı `STATIC_FILES` listesi — **22** rota, loopback `Host` kontrolü ve anahtar redaksiyonu)
- `manifest.webmanifest` — PWA tanımı (`any` + `maskable` ikonlar, `orientation: any`, göreli `./` yolları)
- `sw.js` — Çevrimdışı PWA önbelleği (`ders-avi-v20`, **21** precache dosyası, `/api/` önbellek dışı, çevrimdışı `./index.html` yedeği)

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
