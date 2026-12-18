# AppShelfo email code chalu karo (muft, Brevo)

Ab code user ke email par jayega — password reset aur email verify dono.
Iske liye **Brevo** ka muft account chahiye. Roz 300 email muft, card nahi lagta,
domain khareedna bhi nahi padta. Sirf apna ek email "bhejne wala" verify karna hai.

> Jab tak ye setup nahi hota, purana raasta chalta rahega: code owner ke
> admin page par dikhega. Site tootegi nahi.

## Step 1: Brevo account banao
1. Phone/computer par **brevo.com** kholo.
2. **Sign up free** dabao. Apne Gmail se account banao (wahi email jo AppShelfo ka owner hai).
3. Email par aaya pushti link dabakar account pakka karo.
4. Plan poochhe to **Free** wala chuno. Card ki jaankari mat do — muft plan mein card nahi lagta.

## Step 2: Bhejne wala email verify karo
1. Brevo mein login karke upar apne naam/profile par dabao, phir **Settings** kholo.
2. **Senders, Domains & Dedicated IPs → Senders** kholo.
3. **Add a sender** dabao. Naam mein `AppShelfo` aur email mein apna Gmail daalo, **Save** dabao.
4. Tumhare Gmail par Brevo ka pushti email aayega — usmein link/code hoga, use dabakar/daalkar verify kar lo.
5. Sender ke saamne "Verified" dikhna chahiye. Yahi email user ko "AppShelfo" ke naam se dikhega.

## Step 3: API key banao
1. Brevo mein **Settings → SMTP & API → API Keys** kholo
   (seedha link: app.brevo.com/settings/keys/api).
2. **Generate a new API key** dabao, naam `appshelfo` rakho.
3. Key dikhegi (`xkeysib-` se shuru hoti hai). **Ye key sirf ek baar dikhti hai** — copy karke kahin surakshit likh lo.
4. Dhyaan do: **SMTP key nahi, API key chahiye.** Dono alag hote hain.

## Step 4: Key AppShelfo mein lagao
⚠️ **API key chat mein mat bhejo.** Key matlab tumhare email bhejne ki chaabi hai.

Key lagane ke do raaste hain:
- **Aasan:** Muse ko bolo "email key lagani hai" — Muse ek surakshit wala page kholega,
  wahan key daalna, wo seedha server mein chali jayegi, chat mein nahi dikhegi.
- **Khud karna ho to:** Cloudflare dashboard → Workers → `appshelfo-api` → Settings →
  Variables and Secrets mein ye do cheezein jodo:
  - `BREVO_API_KEY` = tumhari API key (Secret rakho)
  - `EMAIL_FROM` = wahi Gmail jo Step 2 mein verify kiya tha
  - (chaaho to) `EMAIL_FROM_NAME` = `AppShelfo`

Key lagte hi code apne aap email se jaane lagega, kuch aur badalna nahi padega.

## Step 5: Test karo
1. https://appshelfo.pages.dev/login kholo, "Password bhool gaye" mein apna email daalkar **Code maango** dabao.
2. Apna Gmail dekho — "AppShelfo password reset code" wala email aana chahiye.
   Na dikhe to **Spam/Promotions** folder dekho.
3. Code daalkar naya password banao. Ho gaya to sab sahi hai. ✅

## Dhyaan rakhne wali baatein
- Muft plan: roz 300 email. AppShelfo ke liye ye bahut hai.
- Brevo kabhi-kabhi naye account ko pehle jaanchta hai (validation). Email na jaye to
  Brevo mein login karke dekho, koi sandesh aaya hoga. Tab tak purana admin wala raasta chalega.
- Key kabhi kisi ko mat do, GitHub/website par mat daalo.
- Aage kabhi apna domain (jaise appshelfo.com) lo to Brevo mein domain verify karke
  `no-reply@appshelfo.com` se bhej sakte ho — email spam mein kam jayega.
