# Ders Avı

Ders notundan soru üreten oyunlu çalışma uygulaması (PWA). Metin yapıştırılır ya da PDF/TXT yüklenir; doğru cevaplarla canavar yenilir. Günlük seri, aralıklı tekrar sistemi, kavram haritası, bilgi kartları, macera modu ve 1–4 tuşlarıyla cevaplama içerir.

## PC'de Masaüstü Uygulaması Olarak Çalıştırma (Windows)

Google AI Studio'nun servis hesabına bağlı (`Bound account`) Gemini API anahtarlarını tarayıcı CORS ve HTTP referrer kısıtlaması olmadan PC'de uygulama gibi kullanmak için:

1. [`Ders_Avi.vbs`](Ders_Avi.vbs) (veya `Ders_Avi_Baslat.cmd`) dosyasına çift tıklayın. Arka planda konsol penceresi olmadan yerel sunucu (`http://127.0.0.1:4173`) başlar ve Ders Avı ayrı bir uygulama penceresinde açılır.
2. İlk açılışta **Yapay zekâ ayarı (Gemini API — isteğe bağlı)** bölümüne anahtarınızı yapıştırıp **Anahtarı kaydet**'e basın *(veya `.env.example` dosyasını `.env` olarak kopyalayıp `GEMINI_API_KEY=...` satırına yazabilirsiniz)*.
3. Arka plandaki yerel sunucuyu kapatmak istediğinizde `Ders_Avi_Kapat.cmd` dosyasını çalıştırın.

> Gereksinim: Bilgisayarda **Node.js** kurulu olmalıdır (ek `npm install` gerekmez). `.env` dosyası `.gitignore` içindedir ve GitHub'a gönderilmez.

## Canlı Adres

- https://muhammetonurtelli.github.io/ders-avi/

## Uygulama Olarak Kurulum (PWA)

- **Android (Chrome):** Adresi açın, menüden **Ana ekrana ekle / Uygulamayı yükle** seçeneğine dokunun.
- **PC (Chrome / Edge):** Adres çubuğundaki yükleme simgesine tıklayın.

## Not: Yeni Soru Üretimi

Kayıtlı notlar, oyunlar, günlük tekrarlar, istatistikler ve yedekleme çevrimdışı olarak çalışır. Yeni eklenen notlardan otomatik soru üretme özelliği öncelikle `window.claude.use('sample')` ortamını kullanır. `claude.ai` dışında (ör. GitHub Pages) isteğe bağlı olarak sayfadaki **Yapay zekâ ayarı (Gemini API — isteğe bağlı)** bölümünden kendi Gemini API anahtarınızı girebilirsiniz. Anahtar HTML dosyasına gömülmez, yalnızca tarayıcınızda (veya seçerseniz yalnızca o oturumda) tutulur ve yedeklere dahil edilmez.

## Gemini API Anahtarı ve HTTP Referrer Kısıtlaması

1. **Anahtar oluştur:** [Google AI Studio](https://aistudio.google.com/apikey) sayfasına girip **Create API key** ile yeni bir anahtar oluşturun (dilerseniz yeni bir proje seçin).
2. **Kısıtlama ekle:** [Google Cloud Console — Credentials](https://console.cloud.google.com/apis/credentials) sayfasında oluşturduğunuz API anahtarına tıklayın:
   - **Application restrictions** → **Websites** seçin → **Add** ile `https://muhammetonurtelli.github.io/*` adresini ekleyin.
   - **API restrictions** → **Restrict key** seçin → yalnızca **Generative Language API**'yi işaretleyin.
   - **Save** ile kaydedin (kısıtlamanın etkinleşmesi birkaç dakika sürebilir).
3. **Uygulamada kullan:** [Ders Avı](https://muhammetonurtelli.github.io/ders-avi/) sayfasında **Yapay zekâ ayarı (Gemini API — isteğe bağlı)** bölümünü açıp anahtarı yapıştırın ve **Anahtarı kaydet**'e basın.
