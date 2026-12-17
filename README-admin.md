# AppShelfo Admin Panel — khud cheezein daalna

Ye guide tumhare liye hai. Isse tum phone se hi AppShelfo
(https://appshelfo.pages.dev) par naya app, website, file, photo, video
ya link daal sakte ho.

Admin panel ka naam hai **Pages CMS**. Ye tumhare GitHub godown
(repo: `mohdarsh7511-code/appshelfo`) se judta hai aur wahan ki
`data/items.json` file ko ek aasan form se badal deta hai. Website
wahi file padhkar shelf dikhati hai.

## Pehli baar jodna (sirf ek baar)

1. Phone ke Chrome mein **app.pagescms.org** kholo.
2. **Sign in with GitHub** dabao aur apne GitHub account se login karo
   (wahi account jisme `appshelfo` repo hai).
3. Pages CMS tumse **GitHub App install** karne ko kahega. Account chuno,
   phir **Only select repositories** mein sirf `appshelfo` repo chuno
   aur **Install** dabao. (Isse panel ko sirf isi repo mein likhne ki
   ijazat milti hai, baaki kuch nahi.)
4. Repo ki list mein se **appshelfo** kholo. Tumhe
   **"Shelf ki cheezein"** dikhega — wahi tumhari shelf hai.
5. Aasani ke liye Chrome ke menu se **Add to Home screen** kar lo,
   panel app ki tarah khulega.

> Dhyaan do: panel mein Save karne se badlaav GitHub repo mein chala
> jata hai. Website par wo tab dikhega jab site dobara deploy hogi.
> Agar Cloudflare ko GitHub repo se jod diya gaya hai to deploy khud
> ho jayega; nahi to Muse ko bolo "site dobara live karo".

## Nayi website / link daalna (sabse aasan)

1. Panel mein **Shelf ki cheezein** kholo, nayi cheez jodo.
2. Bharo:
   - **ID**: chhota English naam bina space ke, jaise `meri-website`
   - **Naam**: jo shelf par dikhega
   - **Kya hai ye**: Website ya Link chuno
   - **Icon**: ek emoji, jaise 🌐
   - **Varnan**: ek-do line mein batao ye kya hai
   - **Download / Use link**: website ka pura link paste karo
3. **Save** dabao. Deploy ke baad card shelf par aa jayega aur
   "Use karo" dabane se website khulegi.

## Naya app (APK) daalna

**APK seedha panel se nahi chadhta.** APK pehle GitHub Releases
(godown) mein jata hai, panel mein sirf uska link paste hota hai.

1. Chrome mein apna repo kholo:
   `github.com/mohdarsh7511-code/appshelfo`
2. **Releases** mein jao → **Draft a new release** dabao.
3. Tag mein version likho, jaise `v1.0`, naam mein app ka naam.
4. **Attach binaries** wale hisse mein apni APK file chuno aur
   upload hone do.
5. **Publish release** dabao.
6. Release page par APK file ke naam par lamba dabao (ya right click)
   aur **Copy link** karo. Link kuch aisa hoga:
   `https://github.com/mohdarsh7511-code/appshelfo/releases/download/v1.0/app.apk`
7. Ab panel mein nayi cheez jodo: type **App**, naam, varnan, version,
   size bharo aur **Download / Use link** mein wahi link paste karo.
8. Install ke steps aur permissions bhi jod sakte ho — ye app ke
   page par "Install kaise karein" mein dikhenge.
9. **Save** dabao. Deploy ke baad "Download karo" button chalu ho jayega.

## File / photo / video daalna

- Chhoti photo/file panel ke **Media** hisse se `uploads/` folder mein
  chadha sakte ho, phir uska path (jaise `/uploads/photo.jpg`)
  Download link wale khane mein daal do.
- Badi file/video ke liye bhi GitHub Releases wala tareeka hi sahi hai,
  jaise APK ke liye bataya hai.

## Kuch badalna ya hatana

Panel mein **Shelf ki cheezein** kholo, cheez chuno, badlaav karke
Save karo. Hatana ho to wahi se delete kar do. Har Save GitHub mein
darj ho jata hai, to galti ho jaye to purana version wapas laaya
ja sakta hai — Muse ko bol dena.

## Suraksha ki baatein

- Apna password, API key ya koi code kabhi panel ya repo mein mat daalo.
  Repo public hai, jo daala wo sabko dikhega.
- Sirf apni banayi ya ijazat wali cheezein hi shelf par daalo.
- Panel ki ijazat sirf `appshelfo` repo tak rakho.
