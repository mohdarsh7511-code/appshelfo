# AppShelfo — Public Website

Ye folder AppShelfo website ki taiyaar files hai. Ise Cloudflare Pages par
upload karte hi website internet par live ho jayegi — phone aur desktop dono par chalegi.

## Files kya hain

| File | Kaam |
|---|---|
| `index.html` | Asli website (design + saari cheezein isi ek file mein) |
| `privacy.html` | Privacy wala page |
| `robots.txt` | Google ko batata hai ki site search mein dikhani hai |
| `sitemap.xml` | Google ke liye pages ki list |

> Dhyaan do: `robots.txt`, `sitemap.xml` aur `index.html` ke andar abhi
> `https://appshelfo.pages.dev` placeholder domain likha hai. Jab asal link
> mil jaye, to in teeno jagah woh asal link likh kar dobara upload kar dena.

---

## 1) Cloudflare Pages par website live karo (free)

1. Browser mein **dash.cloudflare.com** kholo aur apne email se free account banao.
   Password khud banao aur kisi ko mat bhejo.
2. Left menu mein **Workers & Pages** par jao.
3. **Create** dabao, phir **Pages** tab chuno, phir **Upload assets** wala option lo.
4. Project ka naam **`appshelfo`** likho (isi se link banega: `appshelfo.pages.dev`).
   Agar ye naam pehle se liya ho, to kuch aur likh do — link usi hisaab se banega.
5. Is folder ki saari files (`index.html`, `privacy.html`, `robots.txt`, `sitemap.xml`)
   upload karo. `README.md` upload karne ki zaroorat nahi hai.
6. **Deploy site** dabao. Thodi der mein tumhara link taiyaar ho jayega.
7. Link kholkar phone aur computer dono par check karo.

Baad mein website badalni ho to wahi project kholo, **Create new deployment**
karke nayi files dobara upload kar do. Link wahi rahega.

---

## 2) GitHub Releases se download link jodo (free)

App/file ka asli download GitHub se hoga — website sirf button dikhayegi.

1. **github.com** par apne email se free account banao.
2. Upar **+** dabakar **New repository** banao. Naam kuch aisa rakho:
   `appshelfo-downloads`. **Public** rakho (tabhi sab download kar payenge).
3. Repository kholo, right side **Releases** par jao, **Create a new release** dabao.
4. **Tag** mein version likho, jaise `v2.9`. Title mein app ka naam + version,
   jaise `Muse Haath v2.9`.
5. **Attach binaries** wale hisse mein APK file daalo (phone se bhi ho jayega).
6. **Publish release** dabao.
7. Publish hone ke baad APK file ke naam par lamba press / right-click karke
   uska link copy karo. Link kuch aisa dikhega:
   `https://github.com/TUMHARA-NAAM/appshelfo-downloads/releases/download/v2.9/muse-haath.apk`
8. Ab `index.html` kholo, upar `ITEMS` wali list mein Muse Haath ke neeche
   `downloadUrl: ""` wali line dhoondho aur khaali quotes ke andar woh link paste kar do:
   `downloadUrl: "https://github.com/.../muse-haath.apk"`
9. File save karke Cloudflare Pages par dobara upload kar do (step 1 ke aakhir wala tareeka).
   Ab button par "Jald aa raha hai" ki jagah "Download karo" aayega aur dabate hi
   file GitHub se download hogi.

**Nayi cheez jodna:** `index.html` mein `ITEMS` list ke andar ek `{ ... }` block
copy karke naam, varnan, type (`app` / `website` / `file` / `photo` / `video` / `link`)
aur link badal do. Upar Hindi mein samjhaya bhi gaya hai.

**Suraksha ki baat:** GitHub par kabhi bhi API key, password ya koi secret mat daalo.
Public repository sabko dikhti hai.

---

## 3) Google Search Console mein site jodo (Chrome search ke liye)

Isse Google ko pata chalega ki tumhari website hai, aur "AppShelfo" search
karne par woh dikhne lagegi. Isme kuch din lag sakte hain — turant nahi aata.

1. **search.google.com/search-console** kholo aur apne Google account se login karo.
2. **Add property** dabao. **URL prefix** wala option chuno aur apna pura link likho,
   jaise `https://appshelfo.pages.dev`
3. Google site tumhari hai ye saabit karne ko kahega. Sabse aasan tareeka:
   **HTML tag** wala option — Google ek chhoti si line dega
   (`<meta name="google-site-verification" ...>`). Woh line `index.html` ke
   `<head>` hisse mein daalkar Cloudflare par dobara upload karo, phir
   Search Console mein **Verify** dabao.
4. Verify ho jane ke baad left menu mein **Sitemaps** par jao aur
   `sitemap.xml` likhkar **Submit** kar do.
5. Phir **URL Inspection** mein apna link daalkar **Request indexing** dabao.
6. Kuch din baad Chrome par **AppShelfo** search karke dekho — tumhari website aani chahiye.
   Naam bilkul naya hai, isliye apne naam ki search mein sabse upar aane ke chance achhe hain.
   Aam shabdon (jaise "app download") par upar aane mein samay aur zyada content lagega.

---

## Yaad rakho

- Website ka naam: **AppShelfo**
- Download abhi band hai ("Jald aa raha hai") — GitHub Releases ka link jodte hi chalu ho jayega.
- Sirf apni banayi hui ya haq wali cheezein hi shelf par rakho.
- Koi API key, password ya secret in files mein kabhi mat likho.
