// AppShelfo API — login, submit, admin approval (Cloudflare Worker + D1)
const ALLOWED_ORIGIN = "https://appshelfo.pages.dev";
const TYPES = ["app","website","file","photo","video","link"];
const CATEGORIES = ["tools","games","education","entertainment","business","health","other"];
const MAX_FILE = 25*1024*1024;
const FILE_EXTS = ["apk","exe","msi","zip","pdf","png","jpg","jpeg","webp","gif","mp4","mp3","txt"];
const PLATFORMS = ["android","windows","website","file"];
const SESSION_DAYS = 30;

function corsHeaders(req){
  const origin = req.headers.get("Origin") || "";
  const allow = origin === ALLOWED_ORIGIN ? origin : ALLOWED_ORIGIN;
  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Vary": "Origin",
  };
}
function json(req, data, status=200, extra={}){
  return new Response(JSON.stringify(data), {status, headers:{"Content-Type":"application/json; charset=utf-8", ...corsHeaders(req), ...extra}});
}
function err(req, msg, status=400){ return json(req,{ok:false,error:msg},status); }

const enc = new TextEncoder();
function b64(bytes){ let s=""; for(const b of new Uint8Array(bytes)) s+=String.fromCharCode(b); return btoa(s); }
function unb64(str){ const s=atob(str); const a=new Uint8Array(s.length); for(let i=0;i<s.length;i++)a[i]=s.charCodeAt(i); return a; }
function hex(bytes){ return [...new Uint8Array(bytes)].map(b=>b.toString(16).padStart(2,"0")).join(""); }
async function sha256hex(text){ return hex(await crypto.subtle.digest("SHA-256", enc.encode(text))); }

async function hashPassword(password, saltB64){
  const salt = saltB64 ? unb64(saltB64) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({name:"PBKDF2", salt, iterations:100000, hash:"SHA-256"}, key, 256);
  return {hash: b64(bits), salt: b64(salt)};
}
function timingSafeEqual(a,b){
  if(a.length!==b.length) return false;
  let r=0; for(let i=0;i<a.length;i++) r|=a.charCodeAt(i)^b.charCodeAt(i);
  return r===0;
}

async function rateLimit(env, req, bucket, limit, windowSec){
  // Basic rate limit: D1 table rate_limits(key, count, window_start)
  const ip = req.headers.get("CF-Connecting-IP") || "unknown";
  const key = bucket+":"+ip;
  const now = Math.floor(Date.now()/1000);
  const row = await env.DB.prepare("SELECT count, window_start FROM rate_limits WHERE key=?").bind(key).first();
  if(!row || now - row.window_start >= windowSec){
    await env.DB.prepare("INSERT INTO rate_limits(key,count,window_start) VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET count=1, window_start=excluded.window_start").bind(key, now).run();
    return true;
  }
  if(row.count >= limit) return false;
  await env.DB.prepare("UPDATE rate_limits SET count=count+1 WHERE key=?").bind(key).run();
  return true;
}

async function getSessionUser(env, req){
  let token = null;
  const auth = req.headers.get("Authorization") || "";
  if(auth.startsWith("Bearer ")) token = auth.slice(7).trim();
  if(!token){
    const cookie = req.headers.get("Cookie") || "";
    const m = cookie.match(/(?:^|;\s*)appshelfo_session=([^;]+)/);
    if(m) token = decodeURIComponent(m[1]);
  }
  if(!token) return null;
  const tokenHash = await sha256hex(token);
  const row = await env.DB.prepare(
    "SELECT u.id, u.email, u.name, u.email_verified, u.referral_code, u.points, u.premium_until, s.expires_at FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=?"
  ).bind(tokenHash).first();
  if(!row) return null;
  if(row.expires_at < Math.floor(Date.now()/1000)){
    await env.DB.prepare("DELETE FROM sessions WHERE token_hash=?").bind(tokenHash).run();
    return null;
  }
  return {id:row.id, email:row.email, name:row.name||"", emailVerified:!!row.email_verified, referralCode:row.referral_code||"", points:row.points||0, premiumUntil:row.premium_until||0, tokenHash};
}
function isAdmin(env, user){
  if(!user || !env.ADMIN_EMAIL) return false;
  const email = String(user.email || "").trim().toLowerCase();
  return String(env.ADMIN_EMAIL).split(",").map(e => e.trim().toLowerCase()).filter(Boolean).includes(email);
}
// ---------- Dost ko bulao (referral): cash nahi, points + Premium badge ----------
const REF_POINTS = 50;
const REF_PREMIUM_DAYS = 30;
function cleanRef(v){ return typeof v==="string" ? v.trim().toUpperCase().replace(/[^A-Z0-9]/g,"").slice(0,16) : ""; }
function makeReferralCode(){
  const chars="ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; const bytes=crypto.getRandomValues(new Uint8Array(8));
  return [...bytes].map(b=>chars[b%chars.length]).join("");
}
async function ensureReferralCode(env, userId, existing){
  if(existing) return existing;
  const row=await env.DB.prepare("SELECT referral_code FROM users WHERE id=?").bind(userId).first();
  if(row && row.referral_code) return row.referral_code;
  for(let i=0;i<8;i++){
    const code=makeReferralCode();
    try{
      const res=await env.DB.prepare("UPDATE users SET referral_code=? WHERE id=? AND (referral_code='' OR referral_code IS NULL)").bind(code,userId).run();
      if(res.meta.changes) return code;
      const again=await env.DB.prepare("SELECT referral_code FROM users WHERE id=?").bind(userId).first();
      if(again && again.referral_code) return again.referral_code;
    }catch(e){ /* code takra gaya, dusra banao */ }
  }
  return "";
}
async function referralInfo(env, user){
  const code=await ensureReferralCode(env,user.id,user.referralCode||user.referral_code||"");
  const row=await env.DB.prepare("SELECT points,premium_until FROM users WHERE id=?").bind(user.id).first();
  const cnt=await env.DB.prepare("SELECT COUNT(*) c FROM referrals WHERE referrer_id=?").bind(user.id).first();
  const points=row?row.points||0:0, premiumUntil=row?row.premium_until||0:0;
  return {referralCode:code, referralLink:code?ALLOWED_ORIGIN+"/invite.html?ref="+code:"",
    points, premiumUntil, isPremium:premiumUntil>Math.floor(Date.now()/1000),
    referralCount:cnt?cnt.c||0:0, rewardPoints:REF_POINTS, rewardPremiumDays:REF_PREMIUM_DAYS};
}
async function publicUser(env, user){
  const r=await referralInfo(env,user);
  return {id:user.id,email:user.email,name:user.name||"",emailVerified:!!(user.emailVerified||user.email_verified),
    isAdmin:isAdmin(env,user),...r};
}
async function awardReferral(env, newUserId, rawCode){
  const code=cleanRef(rawCode||"");
  if(code.length<4) return null;
  const referrer=await env.DB.prepare("SELECT id FROM users WHERE referral_code=?").bind(code).first();
  if(!referrer || referrer.id===newUserId) return null;
  const now=Math.floor(Date.now()/1000);
  try{
    await env.DB.prepare("INSERT INTO referrals(referrer_id,referee_id,created_at) VALUES(?,?,?)").bind(referrer.id,newUserId,now).run();
  }catch(e){ return null; } // pehle se inaam mil chuka hai
  const add=REF_PREMIUM_DAYS*86400;
  await env.DB.prepare("UPDATE users SET referred_by=? WHERE id=?").bind(referrer.id,newUserId).run();
  for(const uid of [referrer.id,newUserId]){
    await env.DB.prepare("UPDATE users SET points=COALESCE(points,0)+?, premium_until=CASE WHEN COALESCE(premium_until,0)>? THEN premium_until+? ELSE ? END WHERE id=?")
      .bind(REF_POINTS,now,add,now+add,uid).run();
  }
  return {points:REF_POINTS,premiumDays:REF_PREMIUM_DAYS};
}
async function createSession(env, userId){
  const tokenBytes = crypto.getRandomValues(new Uint8Array(32));
  const token = hex(tokenBytes);
  const tokenHash = await sha256hex(token);
  const now = Math.floor(Date.now()/1000);
  await env.DB.prepare("INSERT INTO sessions(token_hash,user_id,created_at,expires_at) VALUES(?,?,?,?)")
    .bind(tokenHash, userId, now, now + SESSION_DAYS*86400).run();
  return token;
}
function sessionCookie(token){
  return `appshelfo_session=${encodeURIComponent(token)}; Path=/; Max-Age=${SESSION_DAYS*86400}; HttpOnly; Secure; SameSite=None`;
}
const clearCookie = "appshelfo_session=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=None";

function validEmail(e){ return typeof e==="string" && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e) && e.length<=254; }
function cleanStr(v, max){ return typeof v==="string" ? v.trim().slice(0,max) : ""; }
function validHttpUrl(u){
  try{ const x=new URL(u); return x.protocol==="https:" || x.protocol==="http:"; }catch{ return false; }
}

function badLink(u, platform){
  if(!u) return false;
  try{
    const x=new URL(u); const host=x.hostname.toLowerCase();
    if(x.protocol!=="https:" && x.protocol!=="http:") return true;
    if(/^(\d{1,3}\.){3}\d{1,3}$/.test(host)) return true;
    const blocked=["bit.ly","tinyurl.com","t.co","goo.gl","rb.gy","cutt.ly","shorturl.at","is.gd","v.gd"];
    if(blocked.includes(host)) return true;
    if(/\.(bat|cmd|scr|ps1|vbs|js|jar|dmg)$/i.test(x.pathname)) return true;
    if(/\.(exe|msi)$/i.test(x.pathname) && platform!=="windows") return true;
    if(/(free[-_]?robux|free[-_]?vbucks|phishing|verify[-_]?your[-_]?password)/i.test(u)) return true;
    return false;
  }catch{ return true; }
}
async function readJson(req){
  try{ return await req.json(); }catch{ return null; }
}

let schemaReady=false;
async function ensureSchema(env){
  if(schemaReady) return;
  const stmts=[
    "CREATE TABLE IF NOT EXISTS ratings(id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER NOT NULL,item_key TEXT NOT NULL,stars INTEGER NOT NULL,comment TEXT DEFAULT '',comment_status TEXT NOT NULL DEFAULT 'none',created_at INTEGER NOT NULL,UNIQUE(user_id,item_key))",
    "CREATE TABLE IF NOT EXISTS download_counts(item_key TEXT PRIMARY KEY,count INTEGER NOT NULL DEFAULT 0)",
    "CREATE TABLE IF NOT EXISTS files(id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER NOT NULL,filename TEXT NOT NULL,content_type TEXT DEFAULT '',size INTEGER NOT NULL,status TEXT NOT NULL DEFAULT 'pending',created_at INTEGER NOT NULL)",
    "CREATE TABLE IF NOT EXISTS file_chunks(file_id INTEGER NOT NULL,idx INTEGER NOT NULL,data BLOB NOT NULL,PRIMARY KEY(file_id,idx))",
    "CREATE TABLE IF NOT EXISTS password_resets(id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER NOT NULL,code_hash TEXT NOT NULL,expires_at INTEGER NOT NULL,used INTEGER NOT NULL DEFAULT 0,created_at INTEGER NOT NULL)",
    "CREATE TABLE IF NOT EXISTS reports(id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER NOT NULL,item_key TEXT NOT NULL,item_name TEXT DEFAULT '',reason TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'pending',created_at INTEGER NOT NULL,UNIQUE(user_id,item_key))",
    "CREATE TABLE IF NOT EXISTS email_codes(id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER NOT NULL,code_hash TEXT NOT NULL,expires_at INTEGER NOT NULL,used INTEGER NOT NULL DEFAULT 0,created_at INTEGER NOT NULL)",
    "CREATE TABLE IF NOT EXISTS referrals(id INTEGER PRIMARY KEY AUTOINCREMENT,referrer_id INTEGER NOT NULL,referee_id INTEGER NOT NULL UNIQUE,created_at INTEGER NOT NULL)",
  ];
  for(const q of stmts) await env.DB.prepare(q).run();
  const cols=[
    ["submissions","category","TEXT DEFAULT 'other'"],["submissions","icon_url","TEXT DEFAULT ''"],
    ["submissions","screenshot_url","TEXT DEFAULT ''"],["submissions","file_id","INTEGER"],["submissions","platform","TEXT DEFAULT 'android'"],
    ["users","email_verified","INTEGER NOT NULL DEFAULT 0"],["users","google_id","TEXT DEFAULT ''"],
    ["users","referral_code","TEXT DEFAULT ''"],["users","referred_by","INTEGER"],
    ["users","points","INTEGER NOT NULL DEFAULT 0"],["users","premium_until","INTEGER NOT NULL DEFAULT 0"],
  ];
  for(const [t,c,d] of cols){
    const {results}=await env.DB.prepare(`PRAGMA table_info(${t})`).all();
    if(!results.some(r=>r.name===c)) await env.DB.prepare(`ALTER TABLE ${t} ADD COLUMN ${c} ${d}`).run();
  }
  await env.DB.prepare("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_referral_code ON users(referral_code) WHERE referral_code<>''").run();
  schemaReady=true;
}
function makeCode(){ return String(100000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 900000)); }
function emailConfigured(env){ return !!((env.BREVO_API_KEY||env.RESEND_API_KEY) && env.EMAIL_FROM); }
// Code user ke email par bhejo. Brevo (muft, bina domain ke sender email verify karke chalta hai)
// ya Resend (domain verify chahiye). Key env mein na ho to false, purana admin wala raasta chalega.
async function sendCodeEmail(env, to, code, kind){
  if(!emailConfigured(env)) return false;
  const fromName = env.EMAIL_FROM_NAME || "AppShelfo";
  const subject = kind==="reset" ? "AppShelfo password reset code" : "AppShelfo email pushti code";
  const line = kind==="reset"
    ? "Tumhara password reset code hai. Ye 1 ghante tak chalega."
    : "Tumhara email pushti code hai. Ye 24 ghante tak chalega.";
  const text = "Namaste,\n\n"+line+"\n\nCode: "+code+"\n\nAgar ye tumne nahi maanga tha to is email ko chhod do, tumhara account surakshit hai.\n\n- AppShelfo";
  const html = "<div style='font-family:sans-serif;max-width:480px;margin:auto;padding:24px'>"
    +"<h2 style='color:#101828'>AppShelfo</h2><p>"+line+"</p>"
    +"<p style='font-size:32px;font-weight:bold;letter-spacing:6px;color:#101828;background:#fff4e8;padding:16px;text-align:center;border-radius:12px'>"+code+"</p>"
    +"<p style='color:#666'>Agar ye tumne nahi maanga tha to is email ko chhod do, tumhara account surakshit hai.</p></div>";
  try{
    let r;
    if(env.BREVO_API_KEY){
      r = await fetch("https://api.brevo.com/v3/smtp/email",{method:"POST",
        headers:{"api-key":env.BREVO_API_KEY,"Content-Type":"application/json","Accept":"application/json"},
        body:JSON.stringify({sender:{email:env.EMAIL_FROM,name:fromName},to:[{email:to}],subject,textContent:text,htmlContent:html})});
    } else {
      r = await fetch("https://api.resend.com/emails",{method:"POST",
        headers:{"Authorization":"Bearer "+env.RESEND_API_KEY,"Content-Type":"application/json"},
        body:JSON.stringify({from:fromName+" <"+env.EMAIL_FROM+">",to:[to],subject,text,html})});
    }
    return r.ok;
  }catch(e){ return false; }
}

async function itemStats(env, keys){
  const out={};
  for(const k of keys) out[k]={downloads:0,ratingAvg:0,ratingCount:0};
  if(!keys.length) return out;
  const ph=keys.map(()=>"?").join(",");
  const d=await env.DB.prepare(`SELECT item_key,count FROM download_counts WHERE item_key IN (${ph})`).bind(...keys).all();
  for(const r of d.results) if(out[r.item_key]) out[r.item_key].downloads=r.count;
  const r=await env.DB.prepare(`SELECT item_key,AVG(stars) a,COUNT(*) c FROM ratings WHERE item_key IN (${ph}) GROUP BY item_key`).bind(...keys).all();
  for(const x of r.results) if(out[x.item_key]){out[x.item_key].ratingAvg=Math.round(x.a*10)/10;out[x.item_key].ratingCount=x.c;}
  return out;
}

export default {
  async fetch(req, env){
    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/,"") || "/";
    if(req.method === "OPTIONS") return new Response(null,{status:204,headers:corsHeaders(req)});

    try{
      await ensureSchema(env);
      if(path === "/" && req.method==="GET")
        return json(req,{ok:true,service:"AppShelfo API",message:"API chal raha hai"});


      if(path === "/api/config" && req.method==="GET"){
        return json(req,{ok:true,googleEnabled:!!(env.GOOGLE_CLIENT_ID&&env.GOOGLE_CLIENT_SECRET),
          upi: env.UPI_ID ? {id:env.UPI_ID,name:env.UPI_NAME||"AppShelfo"} : null,
          referral:{points:REF_POINTS,premiumDays:REF_PREMIUM_DAYS}});
      }
      if(path === "/api/auth/google" && req.method==="GET"){
        if(!env.GOOGLE_CLIENT_ID||!env.GOOGLE_CLIENT_SECRET) return err(req,"Google login abhi chalu nahi hai.",501);
        const ref=cleanRef(url.searchParams.get("ref")||"");
        const state=hex(crypto.getRandomValues(new Uint8Array(16)))+(ref?"."+ref:"");
        const u=new URL("https://accounts.google.com/o/oauth2/v2/auth");
        u.searchParams.set("client_id",env.GOOGLE_CLIENT_ID);
        u.searchParams.set("redirect_uri",url.origin+"/api/auth/google/callback");
        u.searchParams.set("response_type","code"); u.searchParams.set("scope","openid email profile");
        u.searchParams.set("state",state);
        return new Response(null,{status:302,headers:{Location:u.toString(),"Set-Cookie":`appshelfo_oauth_state=${state}; Path=/; Max-Age=600; HttpOnly; Secure; SameSite=Lax`}});
      }
      if(path === "/api/auth/google/callback" && req.method==="GET"){
        if(!env.GOOGLE_CLIENT_ID||!env.GOOGLE_CLIENT_SECRET) return err(req,"Google login abhi chalu nahi hai.",501);
        const code=url.searchParams.get("code")||""; const state=url.searchParams.get("state")||"";
        const cookie=req.headers.get("Cookie")||""; const m=cookie.match(/appshelfo_oauth_state=([^;]+)/);
        if(!code||!m||m[1]!==state) return err(req,"Google login check fail ho gaya. Phir try karo.",400);
        const tr=await fetch("https://oauth2.googleapis.com/token",{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},
          body:new URLSearchParams({code,client_id:env.GOOGLE_CLIENT_ID,client_secret:env.GOOGLE_CLIENT_SECRET,redirect_uri:url.origin+"/api/auth/google/callback",grant_type:"authorization_code"})});
        const td=await tr.json().catch(()=>({}));
        if(!tr.ok||!td.access_token) return err(req,"Google se login nahi ho paya.",401);
        const ur=await fetch("https://openidconnect.googleapis.com/v1/userinfo",{headers:{Authorization:"Bearer "+td.access_token}});
        const ud=await ur.json().catch(()=>({}));
        if(!ur.ok||!validEmail(ud.email||"")) return err(req,"Google account ki jaankari nahi mili.",401);
        const email=String(ud.email).toLowerCase(); const now=Math.floor(Date.now()/1000);
        let user=await env.DB.prepare("SELECT id FROM users WHERE email=?").bind(email).first();
        const isNewUser=!user; let reward=null;
        if(!user){
          const {hash,salt}=await hashPassword(hex(crypto.getRandomValues(new Uint8Array(24))));
          const res=await env.DB.prepare("INSERT INTO users(email,name,password_hash,salt,created_at,email_verified,google_id) VALUES(?,?,?,?,?,1,?)")
            .bind(email,cleanStr(ud.name,80),hash,salt,now,String(ud.sub||"")).run();
          user={id:res.meta.last_row_id};
        } else {
          await env.DB.prepare("UPDATE users SET email_verified=1,google_id=? WHERE id=?").bind(String(ud.sub||""),user.id).run();
        }
        await ensureReferralCode(env,user.id,"");
        if(isNewUser) reward=await awardReferral(env,user.id,(state.split(".")[1]||""));
        const token=await createSession(env,user.id);
        return new Response(null,{status:302,headers:{Location:ALLOWED_ORIGIN+(reward?"/invite.html?reward=1":"/submit.html"),"Set-Cookie":sessionCookie(token)}});
      }
      if(path === "/api/forgot-password" && req.method==="POST"){
        if(!await rateLimit(env,req,"forgot",5,3600)) return err(req,"Bahut zyada koshish ho gayi. Thodi der baad phir try karo.",429);
        const b=await readJson(req); if(!b) return err(req,"Galat data bheja gaya.");
        const email=cleanStr(b.email,254).toLowerCase();
        if(validEmail(email)){
          const user=await env.DB.prepare("SELECT id FROM users WHERE email=?").bind(email).first();
          if(user){
            const code=makeCode(); const now=Math.floor(Date.now()/1000);
            await env.DB.prepare("UPDATE password_resets SET used=1 WHERE user_id=? AND used=0").bind(user.id).run();
            await env.DB.prepare("INSERT INTO password_resets(user_id,code_hash,expires_at,created_at) VALUES(?,?,?,?)")
              .bind(user.id,await sha256hex(code),now+3600,now).run();
            // Code pehle user ke email par bhejo. Email na jaye to hi admin page wala purana raasta.
            const sent = await sendCodeEmail(env,email,code,"reset");
            if(sent){
              await env.DB.prepare("DELETE FROM rate_limits WHERE key=?").bind("resetcode:"+user.id).run();
            } else {
              await env.DB.prepare("INSERT INTO rate_limits(key,count,window_start) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET count=excluded.count,window_start=excluded.window_start")
                .bind("resetcode:"+user.id,Number(code),now).run();
            }
          }
        }
        return json(req,{ok:true,emailSent:emailConfigured(env),message:emailConfigured(env)
          ? "Agar is email se account hai to code tumhare email par bhej diya gaya hai. Email dekho (spam folder bhi), code neeche daalkar naya password banao."
          : "Agar is email se account hai to reset code taiyaar ho gaya hai. Code ke liye AppShelfo owner se sampark karo, phir neeche code daalkar naya password banao."});
      }
      if(path === "/api/reset-password" && req.method==="POST"){
        if(!await rateLimit(env,req,"reset",10,3600)) return err(req,"Bahut zyada koshish ho gayi. Thodi der baad phir try karo.",429);
        const b=await readJson(req); if(!b) return err(req,"Galat data bheja gaya.");
        const email=cleanStr(b.email,254).toLowerCase(); const code=cleanStr(b.code,10);
        const pw=typeof b.newPassword==="string"?b.newPassword:"";
        if(!validEmail(email)||!/^\d{6}$/.test(code)) return err(req,"Sahi email aur 6 ank ka code daalo.");
        if(pw.length<8||pw.length>200) return err(req,"Naya password kam se kam 8 akshar ka rakho.");
        const user=await env.DB.prepare("SELECT id FROM users WHERE email=?").bind(email).first();
        if(!user) return err(req,"Code galat hai ya samay khatm ho gaya.",400);
        const row=await env.DB.prepare("SELECT id,expires_at FROM password_resets WHERE user_id=? AND code_hash=? AND used=0 ORDER BY created_at DESC LIMIT 1")
          .bind(user.id,await sha256hex(code)).first();
        if(!row||row.expires_at<Math.floor(Date.now()/1000)) return err(req,"Code galat hai ya samay khatm ho gaya.",400);
        const {hash,salt}=await hashPassword(pw);
        await env.DB.prepare("UPDATE users SET password_hash=?,salt=? WHERE id=?").bind(hash,salt,user.id).run();
        await env.DB.prepare("UPDATE password_resets SET used=1 WHERE id=?").bind(row.id).run();
        await env.DB.prepare("DELETE FROM sessions WHERE user_id=?").bind(user.id).run();
        await env.DB.prepare("DELETE FROM rate_limits WHERE key=?").bind("resetcode:"+user.id).run();
        return json(req,{ok:true,message:"Password badal gaya. Ab naye password se login karo."});
      }
      if(path === "/api/verify-email" && req.method==="POST"){
        const user=await getSessionUser(env,req); if(!user) return err(req,"Pehle login karo.",401);
        const b=await readJson(req); if(!b) return err(req,"Galat data bheja gaya.");
        const code=cleanStr(b.code,10);
        if(code==="request"){
          const c=makeCode(); const now=Math.floor(Date.now()/1000);
          await env.DB.prepare("UPDATE email_codes SET used=1 WHERE user_id=? AND used=0").bind(user.id).run();
          await env.DB.prepare("INSERT INTO email_codes(user_id,code_hash,expires_at,created_at) VALUES(?,?,?,?)")
            .bind(user.id,await sha256hex(c),now+86400,now).run();
          const sent = await sendCodeEmail(env,user.email,c,"verify");
          if(sent){
            await env.DB.prepare("DELETE FROM rate_limits WHERE key=?").bind("verifycode:"+user.id).run();
            return json(req,{ok:true,emailSent:true,message:"Code tumhare email par bhej diya gaya hai. Email dekho (spam folder bhi), code yahan daalkar verify kar lo."});
          }
          await env.DB.prepare("INSERT INTO rate_limits(key,count,window_start) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET count=excluded.count,window_start=excluded.window_start")
            .bind("verifycode:"+user.id,Number(c),now).run();
          return json(req,{ok:true,emailSent:false,message:"Pushti code taiyaar hai. Email abhi chalu nahi hai, isliye code owner ke admin page par dikhega — owner se code lekar yahan daalo."});
        }
        if(!/^\d{6}$/.test(code)) return err(req,"6 ank ka code daalo, ya code maangne ke liye request bhejo.");
        const row=await env.DB.prepare("SELECT id,expires_at FROM email_codes WHERE user_id=? AND code_hash=? AND used=0 ORDER BY created_at DESC LIMIT 1")
          .bind(user.id,await sha256hex(code)).first();
        if(!row||row.expires_at<Math.floor(Date.now()/1000)) return err(req,"Code galat hai ya samay khatm ho gaya.",400);
        await env.DB.prepare("UPDATE users SET email_verified=1 WHERE id=?").bind(user.id).run();
        await env.DB.prepare("UPDATE email_codes SET used=1 WHERE id=?").bind(row.id).run();
        await env.DB.prepare("DELETE FROM rate_limits WHERE key=?").bind("verifycode:"+user.id).run();
        return json(req,{ok:true,message:"Email ki pushti ho gayi."});
      }
      if(path === "/api/upload" && req.method==="POST"){
        const user=await getSessionUser(env,req); if(!user) return err(req,"Pehle login karo, phir file daalo.",401);
        if(!await rateLimit(env,req,"upload",10,3600)) return err(req,"Bahut zyada upload ho gaya. Thodi der baad phir try karo.",429);
        const form=await req.formData().catch(()=>null); if(!form) return err(req,"File nahi mili.");
        const file=form.get("file");
        if(!file||typeof file==="string") return err(req,"File chuno.");
        const filename=cleanStr(file.name,180)||"file";
        const ext=(filename.split(".").pop()||"").toLowerCase();
        if(!FILE_EXTS.includes(ext)) return err(req,"Ye file type nahi chalega. APK, Windows EXE/MSI, ZIP, PDF, photo, video ya MP3 daalo.");
        if(file.size<=0||file.size>MAX_FILE) return err(req,"File 25 MB se chhoti rakho.");
        const buf=new Uint8Array(await file.arrayBuffer());
        // Suraksha: file ke andar ka asal nishaan extension se milna chahiye (nakli naam wali file rukegi)
        const head=buf.slice(0,8);
        const isMZ=head[0]===0x4d&&head[1]===0x5a;
        const isOLE=head[0]===0xd0&&head[1]===0xcf&&head[2]===0x11&&head[3]===0xe0;
        const isZIP=head[0]===0x50&&head[1]===0x4b;
        if(ext==="exe"&&!isMZ) return err(req,"Ye asal Windows EXE file nahi lag rahi. Sahi file chuno.");
        if(ext==="msi"&&!isOLE) return err(req,"Ye asal Windows MSI file nahi lag rahi. Sahi file chuno.");
        if((ext==="apk"||ext==="zip")&&!isZIP) return err(req,"Ye file kharab ya nakli lag rahi hai. Sahi file chuno.");
        const now=Math.floor(Date.now()/1000);
        const res=await env.DB.prepare("INSERT INTO files(user_id,filename,content_type,size,status,created_at) VALUES(?,?,?,?,'pending',?)")
          .bind(user.id,filename,cleanStr(file.type,120),file.size,now).run();
        const fileId=res.meta.last_row_id;
        const CH=400*1024;
        for(let i=0,idx=0;i<buf.length;i+=CH,idx++){
          await env.DB.prepare("INSERT INTO file_chunks(file_id,idx,data) VALUES(?,?,?)").bind(fileId,idx,buf.slice(i,i+CH)).run();
        }
        return json(req,{ok:true,fileId,filename,size:file.size,message:"File mil gayi. Form bhejkar approval ka intezaar karo."});
      }
      if(path.startsWith("/api/files/") && req.method==="GET"){
        const id=Number(path.split("/").pop());
        if(!Number.isInteger(id)||id<=0) return err(req,"File nahi mili.",404);
        const f=await env.DB.prepare("SELECT id,user_id,filename,content_type,size,status FROM files WHERE id=?").bind(id).first();
        if(!f) return err(req,"File nahi mili.",404);
        if(f.status!=="approved"){
          const user=await getSessionUser(env,req);
          if(!user||(user.id!==f.user_id&&!isAdmin(env,user))) return err(req,"Ye file abhi approval mein hai.",403);
        }
        const {results}=await env.DB.prepare("SELECT data FROM file_chunks WHERE file_id=? ORDER BY idx").bind(id).all();
        const parts=results.map(r=>new Uint8Array(r.data));
        const total=parts.reduce((a,p)=>a+p.length,0); const out=new Uint8Array(total); let off=0;
        for(const p of parts){out.set(p,off);off+=p.length;}
        return new Response(out,{headers:{...corsHeaders(req),"Content-Type":f.content_type||"application/octet-stream",
          "Content-Disposition":`attachment; filename="${f.filename.replace(/"/g,"")}"`,"Content-Length":String(total)}});
      }
      if(path === "/api/download" && req.method==="POST"){
        if(!await rateLimit(env,req,"download",120,3600)) return err(req,"Bahut zyada koshish ho gayi.",429);
        const b=await readJson(req); if(!b) return err(req,"Galat data bheja gaya.");
        const key=cleanStr(b.itemKey,120); if(!key) return err(req,"Item batao.");
        await env.DB.prepare("INSERT INTO download_counts(item_key,count) VALUES(?,1) ON CONFLICT(item_key) DO UPDATE SET count=count+1").bind(key).run();
        const row=await env.DB.prepare("SELECT count FROM download_counts WHERE item_key=?").bind(key).first();
        return json(req,{ok:true,itemKey:key,downloads:row?row.count:1});
      }
      if(path === "/api/stats" && req.method==="GET"){
        const keys=(url.searchParams.get("keys")||"").split(",").map(x=>x.trim()).filter(Boolean).slice(0,100);
        return json(req,{ok:true,stats:await itemStats(env,keys)});
      }
      if(path === "/api/rate" && req.method==="POST"){
        const user=await getSessionUser(env,req); if(!user) return err(req,"Rating dene ke liye pehle login karo.",401);
        if(!await rateLimit(env,req,"rate",30,3600)) return err(req,"Bahut zyada koshish ho gayi.",429);
        const b=await readJson(req); if(!b) return err(req,"Galat data bheja gaya.");
        const key=cleanStr(b.itemKey,120); const stars=Number(b.stars); const comment=cleanStr(b.comment,500);
        if(!key||!Number.isInteger(stars)||stars<1||stars>5) return err(req,"1 se 5 ke beech rating chuno.");
        const now=Math.floor(Date.now()/1000);
        await env.DB.prepare("INSERT INTO ratings(user_id,item_key,stars,comment,comment_status,created_at) VALUES(?,?,?,?,?,?) ON CONFLICT(user_id,item_key) DO UPDATE SET stars=excluded.stars,comment=excluded.comment,comment_status=excluded.comment_status,created_at=excluded.created_at")
          .bind(user.id,key,stars,comment,comment?"pending":"none",now).run();
        const st=await itemStats(env,[key]);
        return json(req,{ok:true,stats:st[key],message:comment?"Rating mil gayi. Comment owner ke approve karne ke baad dikhega.":"Rating mil gayi. Dhanyavaad!"});
      }
      if(path === "/api/comments" && req.method==="GET"){
        const key=cleanStr(url.searchParams.get("itemKey")||"",120); if(!key) return err(req,"Item batao.");
        const {results}=await env.DB.prepare(
          "SELECT r.stars,r.comment,r.created_at,u.name FROM ratings r JOIN users u ON u.id=r.user_id WHERE r.item_key=? AND r.comment_status='approved' AND r.comment<>'' ORDER BY r.created_at DESC LIMIT 50"
        ).bind(key).all();
        return json(req,{ok:true,comments:results});
      }

      // ---------- Signup ----------
      if(path === "/api/signup" && req.method==="POST"){
        if(!await rateLimit(env,req,"signup",10,3600)) return err(req,"Bahut zyada koshish ho gayi. Thodi der baad phir try karo.",429);
        const b = await readJson(req); if(!b) return err(req,"Galat data bheja gaya.");
        const email = cleanStr(b.email,254).toLowerCase();
        const password = typeof b.password==="string" ? b.password : "";
        const name = cleanStr(b.name,80);
        if(!validEmail(email)) return err(req,"Sahi email daalo.");
        if(password.length < 8) return err(req,"Password kam se kam 8 akshar ka rakho.");
        if(password.length > 200) return err(req,"Password bahut lamba hai.");
        const exists = await env.DB.prepare("SELECT id FROM users WHERE email=?").bind(email).first();
        if(exists) return err(req,"Is email se account pehle se hai. Login karo.",409);
        const {hash,salt} = await hashPassword(password);
        const now = Math.floor(Date.now()/1000);
        const res = await env.DB.prepare("INSERT INTO users(email,name,password_hash,salt,created_at) VALUES(?,?,?,?,?)")
          .bind(email,name,hash,salt,now).run();
        const userId = res.meta.last_row_id;
        await ensureReferralCode(env,userId,"");
        const reward = await awardReferral(env,userId,b.ref||b.referralCode||"");
        const token = await createSession(env,userId);
        const user = await publicUser(env,{id:userId,email,name,emailVerified:false});
        return json(req,{ok:true,user,referralReward:reward},200,{ "Set-Cookie": sessionCookie(token) });
      }

      // ---------- Login ----------
      if(path === "/api/login" && req.method==="POST"){
        if(!await rateLimit(env,req,"login",20,3600)) return err(req,"Bahut zyada koshish ho gayi. Thodi der baad phir try karo.",429);
        const b = await readJson(req); if(!b) return err(req,"Galat data bheja gaya.");
        const email = cleanStr(b.email,254).toLowerCase();
        const password = typeof b.password==="string" ? b.password : "";
        if(!validEmail(email) || !password) return err(req,"Email aur password daalo.");
        const user = await env.DB.prepare("SELECT id,email,name,password_hash,salt,email_verified,referral_code,points,premium_until FROM users WHERE email=?").bind(email).first();
        if(!user) return err(req,"Email ya password galat hai.",401);
        const {hash} = await hashPassword(password, user.salt);
        if(!timingSafeEqual(hash, user.password_hash)) return err(req,"Email ya password galat hai.",401);
        const token = await createSession(env,user.id);
        return json(req,{ok:true,user:await publicUser(env,{...user,referralCode:user.referral_code})},200,{ "Set-Cookie": sessionCookie(token) });
      }

      // ---------- Logout ----------
      if(path === "/api/logout" && req.method==="POST"){
        const user = await getSessionUser(env,req);
        if(user) await env.DB.prepare("DELETE FROM sessions WHERE token_hash=?").bind(user.tokenHash).run();
        return json(req,{ok:true},200,{ "Set-Cookie": clearCookie });
      }

      // ---------- Me ----------
      if(path === "/api/me" && req.method==="GET"){
        const user = await getSessionUser(env,req);
        if(!user) return err(req,"Login nahi hai.",401);
        return json(req,{ok:true,user:await publicUser(env,user)});
      }

      // ---------- Dost ko bulao ----------
      if(path === "/api/referral" && req.method==="GET"){
        const user = await getSessionUser(env,req);
        if(!user) return err(req,"Login nahi hai.",401);
        return json(req,{ok:true,referral:await referralInfo(env,user)});
      }

      // ---------- Submit ----------
      if(path === "/api/submit" && req.method==="POST"){
        const user = await getSessionUser(env,req);
        if(!user) return err(req,"Pehle login karo, phir apna app/website daalo.",401);
        if(!await rateLimit(env,req,"submit",20,3600)) return err(req,"Bahut zyada submit ho gaya. Thodi der baad phir try karo.",429);
        const dayAgo=Math.floor(Date.now()/1000)-86400;
        const today=await env.DB.prepare("SELECT COUNT(*) c FROM submissions WHERE user_id=? AND created_at>?").bind(user.id,dayAgo).first();
        if(today && today.c>=5) return err(req,"Ek din mein 5 se zyada cheezein nahi bhej sakte. Kal phir try karo.",429);
        const b = await readJson(req); if(!b) return err(req,"Galat data bheja gaya.");
        const name = cleanStr(b.name,100);
        const type = cleanStr(b.type,20).toLowerCase();
        const description = cleanStr(b.description,1000);
        const link = cleanStr(b.link || b.downloadUrl, 2000);
        const icon = cleanStr(b.icon,16) || "📦";
        const category = CATEGORIES.includes(cleanStr(b.category,30).toLowerCase()) ? cleanStr(b.category,30).toLowerCase() : "other";
        let platform = cleanStr(b.platform,20).toLowerCase();
        if(!PLATFORMS.includes(platform)) platform = (type==="website"||type==="link") ? "website" : (type==="app" ? "android" : "file");
        const iconUrl = cleanStr(b.iconUrl,2000); const screenshotUrl = cleanStr(b.screenshotUrl,2000);
        const fileId = Number(b.fileId)||null;
        const version = cleanStr(b.version,40);
        const size = cleanStr(b.size,40);
        if(name.length < 2) return err(req,"Naam daalo (kam se kam 2 akshar).");
        if(!TYPES.includes(type)) return err(req,"Type chuno: app, website, file, photo, video ya link.");
        if(description.length < 10) return err(req,"Varnan thoda bada likho (kam se kam 10 akshar) taaki log samjhein ye kya hai.");
        if(link && badLink(link, platform)) return err(req,"Ye link surakshit nahi lag raha. Seedha asal download/website link daalo, chhota (short) link nahi chalega.");
        if(iconUrl && (!validHttpUrl(iconUrl)||badLink(iconUrl))) return err(req,"Icon photo ka sahi link daalo.");
        if(screenshotUrl && (!validHttpUrl(screenshotUrl)||badLink(screenshotUrl))) return err(req,"Screenshot ka sahi link daalo.");
        let finalLink = link;
        if(fileId){
          const f=await env.DB.prepare("SELECT id,filename,size FROM files WHERE id=? AND user_id=?").bind(fileId,user.id).first();
          if(!f) return err(req,"Upload ki hui file nahi mili. Phir se upload karo.");
          const fext=(String(f.filename).split(".").pop()||"").toLowerCase();
          if((fext==="exe"||fext==="msi")&&platform!=="windows") return err(req,"Windows file ke liye platform Windows chuno.");
          if(fext==="apk"&&platform==="windows") return err(req,"APK Android ki file hai — platform Android chuno ya Windows file daalo.");
          finalLink = url.origin + "/api/files/" + fileId;
        } else if(!validHttpUrl(link)) return err(req,"Sahi link daalo, ya file upload karo.");
        const now = Math.floor(Date.now()/1000);
        const res = await env.DB.prepare(
          "INSERT INTO submissions(user_id,name,type,description,link,icon,version,size,status,created_at,category,icon_url,screenshot_url,file_id,platform) VALUES(?,?,?,?,?,?,?,?,'pending',?,?,?,?,?,?)"
        ).bind(user.id,name,type,description,finalLink,icon,version,size,now,category,iconUrl,screenshotUrl,fileId,platform).run();
        return json(req,{ok:true,id:res.meta.last_row_id,status:"pending",
          message:"Mil gaya! Owner ke approve karte hi ye shelf par dikhega."});
      }

      // ---------- My submissions ----------
      if(path === "/api/my-submissions" && req.method==="GET"){
        const user = await getSessionUser(env,req);
        if(!user) return err(req,"Login nahi hai.",401);
        const {results} = await env.DB.prepare(
          "SELECT id,name,type,platform,category,description,link,icon,icon_url,screenshot_url,file_id,version,size,status,created_at FROM submissions WHERE user_id=? ORDER BY created_at DESC LIMIT 100"
        ).bind(user.id).all();
        return json(req,{ok:true,submissions:results});
      }

      // ---------- Approved (public) ----------
      if(path === "/api/approved" && req.method==="GET"){
        const {results} = await env.DB.prepare(
          "SELECT s.id,s.name,s.type,s.platform,s.category,s.description,s.link,s.icon,s.icon_url,s.screenshot_url,s.file_id,s.version,s.size,s.created_at,s.user_id,u.name AS owner_name,u.premium_until AS owner_premium_until FROM submissions s JOIN users u ON u.id=s.user_id WHERE s.status='approved' ORDER BY s.created_at DESC LIMIT 200"
        ).all();
        const stats = await itemStats(env, results.map(r=>"user-"+r.id));
        const items = results.map(r=>({
          id:"user-"+r.id, name:r.name, type:r.type, platform:r.platform||"android", category:r.category||"other", description:r.description,
          downloadUrl:r.link, icon:r.icon||"📦", iconUrl:r.icon_url||"", screenshotUrl:r.screenshot_url||"",
          version:r.version||"", size:r.size||"", badge:"", installSteps:[], permissions:[], ownerName:r.owner_name||"", ownerPremium:(r.owner_premium_until||0)>Math.floor(Date.now()/1000), userId:r.user_id, createdAt:r.created_at,
          downloads:stats["user-"+r.id]?.downloads||0, ratingAvg:stats["user-"+r.id]?.ratingAvg||0, ratingCount:stats["user-"+r.id]?.ratingCount||0
        }));
        return json(req,{ok:true,items});
      }

      if(path === "/api/report" && req.method==="POST"){
        const user=await getSessionUser(env,req); if(!user) return err(req,"Report karne ke liye pehle login karo.",401);
        if(!await rateLimit(env,req,"report",20,3600)) return err(req,"Bahut zyada report ho gayi. Thodi der baad try karo.",429);
        const b=await readJson(req); if(!b) return err(req,"Galat data bheja gaya.");
        const itemKey=cleanStr(b.itemKey,120); const itemName=cleanStr(b.itemName,100); const reason=cleanStr(b.reason,500);
        if(!itemKey||reason.length<5) return err(req,"Report ki wajah thodi saaf likho (kam se kam 5 akshar).");
        const now=Math.floor(Date.now()/1000);
        await env.DB.prepare("INSERT INTO reports(user_id,item_key,item_name,reason,status,created_at) VALUES(?,?,?,?,'pending',?) ON CONFLICT(user_id,item_key) DO UPDATE SET item_name=excluded.item_name,reason=excluded.reason,status='pending',created_at=excluded.created_at")
          .bind(user.id,itemKey,itemName,reason,now).run();
        return json(req,{ok:true,message:"Report mil gayi. Owner check karke sahi kadam lega. Dhanyavaad!"});
      }
      if(path === "/api/developer" && req.method==="GET"){
        const uid=Number(url.searchParams.get("userId"));
        if(!Number.isInteger(uid)||uid<=0) return err(req,"Developer nahi mila.",404);
        const dev=await env.DB.prepare("SELECT id,name,created_at,points,premium_until FROM users WHERE id=?").bind(uid).first();
        if(!dev) return err(req,"Developer nahi mila.",404);
        const {results}=await env.DB.prepare(
          "SELECT s.id,s.name,s.type,s.platform,s.category,s.description,s.link,s.icon,s.icon_url,s.screenshot_url,s.version,s.size,s.created_at FROM submissions s WHERE s.user_id=? AND s.status='approved' ORDER BY s.created_at DESC LIMIT 200"
        ).bind(uid).all();
        const stats=await itemStats(env,results.map(r=>"user-"+r.id));
        return json(req,{ok:true,developer:{id:dev.id,name:dev.name||"AppShelfo developer",joinedAt:dev.created_at,points:dev.points||0,isPremium:(dev.premium_until||0)>Math.floor(Date.now()/1000)},
          items:results.map(r=>({id:"user-"+r.id,name:r.name,type:r.type,platform:r.platform||"android",category:r.category||"other",description:r.description,downloadUrl:r.link,icon:r.icon||"📦",iconUrl:r.icon_url||"",screenshotUrl:r.screenshot_url||"",version:r.version||"",size:r.size||"",createdAt:r.created_at,downloads:stats["user-"+r.id]?.downloads||0,ratingAvg:stats["user-"+r.id]?.ratingAvg||0,ratingCount:stats["user-"+r.id]?.ratingCount||0}))});
      }

      // ---------- Admin ----------
      if(path.startsWith("/api/admin/")){
        const user = await getSessionUser(env,req);
        if(!user) return err(req,"Login nahi hai.",401);
        if(!isAdmin(env,user)) return err(req,"Ye sirf owner ke liye hai.",403);

        if(path === "/api/admin/stats" && req.method==="GET"){
          const q=async(sql)=>{const r=await env.DB.prepare(sql).first();return r?Number(r.c||0):0;};
          return json(req,{ok:true,stats:{
            users:await q("SELECT COUNT(*) c FROM users"),
            submissions:await q("SELECT COUNT(*) c FROM submissions"),
            pending:await q("SELECT COUNT(*) c FROM submissions WHERE status='pending'"),
            approved:await q("SELECT COUNT(*) c FROM submissions WHERE status='approved'"),
            downloads:await q("SELECT COALESCE(SUM(count),0) c FROM download_counts"),
            reports:await q("SELECT COUNT(*) c FROM reports WHERE status='pending'"),
            referrals:await q("SELECT COUNT(*) c FROM referrals")
          }});
        }
        if(path === "/api/admin/reports" && req.method==="GET"){
          const {results}=await env.DB.prepare(
            "SELECT r.id,r.item_key,r.item_name,r.reason,r.status,r.created_at,u.email AS user_email,u.name AS user_name FROM reports r JOIN users u ON u.id=r.user_id WHERE r.status='pending' ORDER BY r.created_at ASC LIMIT 100"
          ).all();
          return json(req,{ok:true,reports:results});
        }
        if(path === "/api/admin/report-dismiss" && req.method==="POST"){
          const b=await readJson(req); if(!b) return err(req,"Galat data bheja gaya.");
          const id=Number(b.id); if(!Number.isInteger(id)||id<=0) return err(req,"Sahi id bhejo.");
          const res=await env.DB.prepare("UPDATE reports SET status='dismissed' WHERE id=?").bind(id).run();
          if(!res.meta.changes) return err(req,"Report nahi mili.",404);
          return json(req,{ok:true,id,status:"dismissed"});
        }
        if(path === "/api/admin/remove-item" && req.method==="POST"){
          const b=await readJson(req); if(!b) return err(req,"Galat data bheja gaya.");
          const key=cleanStr(b.itemKey,120);
          const m=key.match(/^user-(\d+)$/);
          if(!m) return err(req,"Ye item yahan se nahi hat sakta. Shelf ki apni cheez Pages CMS se hatao.");
          const id=Number(m[1]);
          const sub=await env.DB.prepare("SELECT file_id FROM submissions WHERE id=?").bind(id).first();
          if(!sub) return err(req,"Item nahi mila.",404);
          await env.DB.prepare("UPDATE submissions SET status='rejected' WHERE id=?").bind(id).run();
          if(sub.file_id) await env.DB.prepare("UPDATE files SET status='rejected' WHERE id=?").bind(sub.file_id).run();
          await env.DB.prepare("UPDATE reports SET status='actioned' WHERE item_key=? AND status='pending'").bind(key).run();
          return json(req,{ok:true,itemKey:key,status:"removed"});
        }
        if(path === "/api/admin/pending" && req.method==="GET"){
          const {results} = await env.DB.prepare(
            "SELECT s.id,s.name,s.type,s.platform,s.category,s.description,s.link,s.icon,s.icon_url,s.screenshot_url,s.file_id,s.version,s.size,s.status,s.created_at,u.email AS user_email,u.name AS user_name FROM submissions s JOIN users u ON u.id=s.user_id WHERE s.status='pending' ORDER BY s.created_at ASC LIMIT 200"
          ).all();
          return json(req,{ok:true,submissions:results});
        }
        if(path === "/api/admin/all" && req.method==="GET"){
          const {results} = await env.DB.prepare(
            "SELECT s.id,s.name,s.type,s.platform,s.category,s.description,s.link,s.icon,s.icon_url,s.screenshot_url,s.file_id,s.version,s.size,s.status,s.created_at,u.email AS user_email,u.name AS user_name FROM submissions s JOIN users u ON u.id=s.user_id ORDER BY s.created_at DESC LIMIT 200"
          ).all();
          return json(req,{ok:true,submissions:results});
        }
        if(path === "/api/admin/reset-requests" && req.method==="GET"){
          const now=Math.floor(Date.now()/1000);
          const {results}=await env.DB.prepare(
            "SELECT u.email,u.name,rl.count AS code,rl.window_start AS created_at FROM rate_limits rl JOIN users u ON u.id=CAST(substr(rl.key,11) AS INTEGER) WHERE rl.key LIKE 'resetcode:%' AND rl.window_start>? ORDER BY rl.window_start DESC LIMIT 50"
          ).bind(now-3600).all();
          const v=await env.DB.prepare(
            "SELECT u.email,u.name,rl.count AS code,rl.window_start AS created_at FROM rate_limits rl JOIN users u ON u.id=CAST(substr(rl.key,12) AS INTEGER) WHERE rl.key LIKE 'verifycode:%' AND rl.window_start>? ORDER BY rl.window_start DESC LIMIT 50"
          ).bind(now-86400).all();
          return json(req,{ok:true,resetRequests:results,verifyRequests:v.results});
        }
        if(path === "/api/admin/comments" && req.method==="GET"){
          const {results}=await env.DB.prepare(
            "SELECT r.id,r.item_key,r.stars,r.comment,r.created_at,u.email AS user_email,u.name AS user_name FROM ratings r JOIN users u ON u.id=r.user_id WHERE r.comment_status='pending' ORDER BY r.created_at ASC LIMIT 100"
          ).all();
          return json(req,{ok:true,comments:results});
        }
        if((path === "/api/admin/comment-approve" || path === "/api/admin/comment-reject") && req.method==="POST"){
          const b=await readJson(req); if(!b) return err(req,"Galat data bheja gaya.");
          const id=Number(b.id); if(!Number.isInteger(id)||id<=0) return err(req,"Sahi id bhejo.");
          const st=path.endsWith("approve")?"approved":"rejected";
          const res=await env.DB.prepare("UPDATE ratings SET comment_status=? WHERE id=?").bind(st,id).run();
          if(!res.meta.changes) return err(req,"Comment nahi mila.",404);
          return json(req,{ok:true,id,status:st});
        }
        if((path === "/api/admin/approve" || path === "/api/admin/reject") && req.method==="POST"){
          const b = await readJson(req); if(!b) return err(req,"Galat data bheja gaya.");
          const id = Number(b.id);
          if(!Number.isInteger(id) || id<=0) return err(req,"Sahi id bhejo.");
          const status = path.endsWith("approve") ? "approved" : "rejected";
          const sub = await env.DB.prepare("SELECT file_id FROM submissions WHERE id=?").bind(id).first();
          const res = await env.DB.prepare("UPDATE submissions SET status=? WHERE id=?").bind(status,id).run();
          if(sub && sub.file_id) await env.DB.prepare("UPDATE files SET status=? WHERE id=?").bind(status,sub.file_id).run();
          if(!res.meta.changes) return err(req,"Ye submission nahi mila.",404);
          return json(req,{ok:true,id,status});
        }
        return err(req,"Ye raasta nahi hai.",404);
      }

      return err(req,"Ye raasta nahi hai.",404);
    }catch(e){
      return err(req,"Server par kuch gadbad ho gayi. Thodi der baad phir try karo.",500);
    }
  }
};
