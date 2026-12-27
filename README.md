# Ders Avı

Ders notundan soru üreten oyunlu çalışma uygulaması (PWA). Metin yapıştırılır ya da PDF/TXT/fotoğraf yüklenir; doğru cevaplarla canavar yenilir. Günlük seri, aralıklı tekrar sistemi, kavram haritası, bilgi kartları, macera modu, açık uçlu değerlendirme ve 1–4 tuşlarıyla cevaplama içerir.

## PC'de Masaüstü Uygulaması Olarak Çalıştırma (Windows)

Google AI Studio'nun servis hesabına bağlı (`Bound account`) Gemini API anahtarlarını tarayıcı CORS ve HTTP referrer kısıtlaması olmadan PC'de uygulama gibi kullanmak için:

1. [`Ders_Avi.vbs`](Ders_Avi.vbs) (veya `Ders_Avi_Baslat.cmd`) dosyasına çift tıklayın. Arka planda konsol penceresi olmadan yerel sunucu (`http://127.0.0.1:4173`) başlar ve Ders Avı ayrı bir uygulama penceresinde açılır.
2. İlk açılışta **Yapay zekâ ayarı (Gemini API — isteğe bağlı)** bölümüne anahtarınızı yapıştırıp **Anahtarı kaydet**'e basın *(varsayılan model `gemini-3.5-flash-lite`; **Bağlantıyı test et** ile hemen doğrulayabilirsiniz)*. Dilerseniz `.env.example` dosyasını `.env` olarak kopyalayıp `GEMINI_API_KEY=...` satırına da yazabilirsiniz.
3. Arka plandaki yerel sunucuyu kapatmak istediğinizde `Ders_Avi_Kapat.cmd` dosyasını çalıştırın.

> Gereksinim: Bilgisayarda **Node.js** kurulu olmalıdır (ek `npm install` gerekmez). `.env` dosyası `.gitignore` içindedir ve GitHub'a gönderilmez. Yerel sunucu yalnızca `127.0.0.1`/`localhost` isteklerini kabul eder ve loglarda/hatalarda API anahtarlarını maskeler.

## Canlı Adres (GitHub Pages)

- https://muhammetonurtelli.github.io/ders-avi/

## Uygulama Olarak Kurulum (PWA)

- **Android (Chrome):** Adresi açın, menüden **Ana ekrana ekle / Uygulamayı yükle** seçeneğine dokunun.
- **PC (Chrome / Edge):** Adres çubuğundaki yükleme simgesine tıklayın.

## Not: Yeni Soru Üretimi ve Çevrimdışı Kullanım

Kayıtlı notlar, önbelleklenmiş soru setleri (`set:`), oyunlar, günlük tekrarlar, istatistikler ve yedekleme çevrimdışı olarak çalışır (`sw.js` `v7`). Yeni eklenen notlardan otomatik soru üretme özelliği öncelikle `window.claude.use('sample')` ortamını kullanır; `claude.ai` dışında isteğe bağlı olarak **Yapay zekâ ayarı (Gemini API — isteğe bağlı)** bölümünden kendi Gemini API anahtarınızı girebilirsiniz (`gemini-3.5-flash-lite`, `gemini-3-flash-preview`, `gemini-2.5-flash-lite`). Anahtar HTML dosyasına gömülmez, yalnızca tarayıcınızda (veya seçerseniz yalnızca o oturumda) tutulur ve yedeklere dahil edilmez.

## Gemini API Anahtarı ve HTTP Referrer Kısıtlaması

1. **Anahtar oluştur:** [Google AI Studio](https://aistudio.google.com/apikey) sayfasına girip **Create API key** ile yeni bir anahtar oluşturun.
2. **Kısıtlama ekle (yalnızca standart / servis hesabına bağlı olmayan anahtarlar için):** [Google Cloud Console — Credentials](https://console.cloud.google.com/apis/credentials) sayfasında anahtara tıklayın:
   - **Application restrictions** → **Websites** seçin → **Add** ile `https://muhammetonurtelli.github.io/*` adresini ekleyin.
   - **API restrictions** → **Restrict key** seçin → yalnızca **Generative Language API**'yi işaretleyip **Save**'e basın.
3. **Not (`Bound account`):** Google AI Studio'nun servis hesabına bağlı (`Bound account`) yeni anahtarlarında **Websites** kısıtlaması Google tarafından devre dışı bırakılır. Bu anahtarları en güvenli şekilde yukarıdaki **PC'de Masaüstü Uygulaması** (`127.0.0.1:4173`) üzerinden kullanabilirsiniz.
4. **Uygulamada kullan:** [Ders Avı](https://muhammetonurtelli.github.io/ders-avi/) veya yerel `http://127.0.0.1:4173` penceresinde **Yapay zekâ ayarı (Gemini API — isteğe bağlı)** bölümüne anahtarı yapıştırıp **Anahtarı kaydet** ve **Bağlantıyı test et** butonlarına basın.
