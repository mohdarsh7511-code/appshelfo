# AppShelfo upgrade guide (2026-12-17)

## Auto-live (Pages CMS Save -> site live)
Do raaste hain, ek chuno:
1. Cloudflare dashboard se project dobara banao: Workers & Pages -> purana appshelfo project delete -> Create -> Pages -> Connect to Git -> repo mohdarsh7511-code/appshelfo, naam appshelfo, branch main, build command khaali, output /. Site kuch minute down rahegi, URL wahi rahega.
2. Ya GitHub Action wala raasta: repo mein .github/workflows/deploy.yml hai. GitHub repo Settings -> Secrets -> Actions mein CLOUDFLARE_API_TOKEN (Pages edit permission wala token Cloudflare dashboard se banao) aur CLOUDFLARE_ACCOUNT_ID daalo. Phir har push/Pages CMS Save par site khud live hogi. Token kisi ko mat bhejo.

## Google login chalu karna
Google Cloud Console mein OAuth client banao, redirect URI: https://appshelfo-api.musehaath.workers.dev/api/auth/google/callback
Phir Worker appshelfo-api ke env mein GOOGLE_CLIENT_ID aur GOOGLE_CLIENT_SECRET daalo. Button khud dikhne lagega.

## UPI donation chalu karna
Worker env mein UPI_ID (tumhari asal UPI ID) aur UPI_NAME daalo. Donation section khud dikhne lagega.

## Password reset / email pushti
Email service abhi nahi hai. User code maangta hai, code owner ke /admin page par dikhta hai. Pehchan pakki karke code user ko do.
