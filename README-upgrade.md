# AppShelfo upgrade guide (2026-12-18)

## Muft Tools aur Dost ko bulao (live)
- `tools.html` — photo resize (exam form size/KB), status maker, image compress, shabd gino.
  Photo browser mein hi rehti hai, server par nahi jaati.
- `invite.html` — har user ka apna link. Dost usi link se naya account banaye to
  dono ko 50 points aur 30 din ka free Premium badge milta hai. Cash nahi milta.
  Login page par bhi apna link, points aur WhatsApp share button dikhta hai.

## Auto-live (Pages CMS Save -> site apne aap live)
Cloudflare project abhi direct-upload hai, isliye wo GitHub se seedha nahi jud sakta.
Project delete karke dobara banana ek raasta hai, lekin wo owner ki alag ijazat bina
nahi karna hai. Dusra taiyaar raasta GitHub Action hai, bina kuch delete kiye:

1. **Pehle repo taaza karo.** GitHub repo `mohdarsh7511-code/appshelfo` mein site ki
   saari taaza file honi chahiye (index, login, submit, admin, developer, privacy,
   tools, invite, theme.css, app.js, sw.js, manifest, icon, robots, sitemap,
   data/items.json, .pages.yml) aur `.github/workflows/deploy.yml` file bhi.
   Agar repo purana raha to auto-live purani site live kar dega.
2. **Cloudflare token banao.** Sahi Cloudflare account (sget7035 wala) mein
   My Profile -> API Tokens -> Create Token -> "Edit Cloudflare Workers" jaisa
   template lo ya Custom token mein Account -> Cloudflare Pages -> Edit permission do.
   Token sirf ek baar dikhta hai, chat mein mat bhejo.
3. **GitHub mein secret daalo.** Repo -> Settings -> Secrets and variables ->
   Actions -> New repository secret:
   - `CLOUDFLARE_API_TOKEN` = upar wala token
   - `CLOUDFLARE_ACCOUNT_ID` = Cloudflare dashboard ke Workers & Pages page par
     dikhne wala Account ID
4. **Test karo.** Pages CMS mein chhota sa badlav Save karo, phir repo ke
   Actions tab mein "AppShelfo live karo" chalta dikhega. Khatm hone par
   https://appshelfo.pages.dev par badlav dikhna chahiye.
5. Uske baad har Pages CMS Save par site khud live hogi. Token kabhi code ya
   chat mein mat daalo, sirf GitHub secret mein rakho.

## Google login chalu karna (button abhi chhupa hai)
Code taiyaar hai, lekin Google ka OAuth client bane bina button nahi dikhega.
Nakli button jaan-bujhkar nahi dikhaya gaya hai. Owner ko ye karna hai:

1. https://console.cloud.google.com kholo, sahi Google account se login karo.
2. Naya project banao, naam `AppShelfo` rakho.
3. APIs & Services -> OAuth consent screen: External chuno, app ka naam
   AppShelfo, apna email daalo, Save karo. Test user mein apna email jodo
   (jab tak app publish na ho, sirf test user login kar payenge).
4. APIs & Services -> Credentials -> Create Credentials -> OAuth client ID ->
   Application type: **Web application**, naam `AppShelfo`.
5. Authorized JavaScript origins mein daalo: `https://appshelfo.pages.dev`
6. Authorized redirect URIs mein daalo:
   `https://appshelfo-api.musehaath.workers.dev/api/auth/google/callback`
7. Create dabane par Client ID aur Client Secret milega. Secret chat mein mat bhejo.
8. Cloudflare dashboard (sget7035 wala account) -> Workers & Pages ->
   `appshelfo-api` -> Settings -> Variables and Secrets mein jodo:
   - `GOOGLE_CLIENT_ID` = Client ID
   - `GOOGLE_CLIENT_SECRET` = Client Secret (Secret type rakho)
   Purane variable (ADMIN_EMAIL, BREVO_API_KEY, EMAIL_FROM) aur D1 binding mat chhedo.
9. Save/deploy karo. Login page par "Google se login karo" button khud dikhne
   lagega. Dost ke link se aaya user Google se account banaye to referral inaam
   bhi milega.
10. Sabke liye kholne ke liye OAuth consent screen ko Publish karo. Google
    kabhi-kabhi jaanch maangta hai, usme samay lag sakta hai.

## UPI donation chalu karna (section abhi chhupa hai)
UPI ID abhi mili nahi hai, isliye donation wala hissa site par dikhai nahi deta.
Nakli ID jaan-bujhkar nahi daali gayi hai. ID milte hi:

1. Cloudflare dashboard (sget7035 wala account) -> Workers & Pages ->
   `appshelfo-api` -> Settings -> Variables and Secrets mein jodo:
   - `UPI_ID` = tumhari asal UPI ID (jaise naam@bank)
   - `UPI_NAME` = naam jo UPI app mein dikhe (jaise AppShelfo)
   Purane variable aur D1 binding mat chhedo.
2. Save/deploy karo. Home page ke neeche donation wala hissa khud dikhne lagega,
   "UPI se bhejo" button aur ID copy karne ka button ke saath.
3. Apne phone se ek chhoti rakam bhejkar test kar lo ki paisa sahi jagah ja raha hai.
UPI ID paisa lene ke liye hoti hai, use batana surakshit hai. PIN ya OTP kabhi
kisi ko mat do.

## Password reset / email pushti
Code ab user ke email par jaata hai (Brevo laga hai, 2026-12-18 ko test ho gaya).
Email na jaye to hi purana raasta chalta hai jisme code owner ke /admin page par
dikhta hai.
