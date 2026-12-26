# Ders Avı

Ders notundan soru üreten oyunlu çalışma uygulaması (PWA). Metin yapıştırılır ya da PDF/TXT yüklenir; doğru cevaplarla canavar yenilir. Günlük seri, aralıklı tekrar sistemi, kavram haritası, bilgi kartları, macera modu ve 1–4 tuşlarıyla cevaplama içerir.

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
