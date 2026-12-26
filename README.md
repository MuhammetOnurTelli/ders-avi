# Ders Avı

Ders notundan soru üreten oyunlu çalışma uygulaması (PWA). Metin yapıştırılır ya da PDF/TXT yüklenir; doğru cevaplarla canavar yenilir. Günlük seri, aralıklı tekrar sistemi, kavram haritası, bilgi kartları, macera modu ve 1–4 tuşlarıyla cevaplama içerir.

## Canlı Adres

- https://muhammetonurtelli.github.io/ders-avi/

## Uygulama Olarak Kurulum (PWA)

- **Android (Chrome):** Adresi açın, menüden **Ana ekrana ekle / Uygulamayı yükle** seçeneğine dokunun.
- **PC (Chrome / Edge):** Adres çubuğundaki yükleme simgesine tıklayın.

## Not: Yeni Soru Üretimi

Kayıtlı notlar, oyunlar, günlük tekrarlar, istatistikler ve yedekleme çevrimdışı olarak çalışır. Yeni eklenen notlardan otomatik soru üretme özelliği `window.claude.use('sample')` ortamını kullanır; Claude dışındaki tarayıcılarda bu özelliği kullanmak için küçük bir backend/API proxy bağlanması gerekir (API anahtarı doğrudan HTML içine konulmamalıdır).
