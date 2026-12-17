// AppShelfo API — login, submit, admin approval (Cloudflare Worker + D1)
const ALLOWED_ORIGIN = "https://appshelfo.pages.dev";
const TYPES = ["app","website","file","photo","video","link"];
const CATEGORIES = ["tools","games","education","entertainment","business","health","other"];
const MAX_FILE = 25*1024*1024;
const FILE_EXTS = ["apk","zip","pdf","png","jpg","jpeg","webp","gif","mp4","mp3","txt"];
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
    "SELECT u.id, u.email, u.name, u.email_verified, s.expires_at FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=?"
  ).bind(tokenHash).first();
  if(!row) return null;
  if(row.expires_at < Math.floor(Date.now()/1000)){
    await env.DB.prepare("DELETE FROM sessions WHERE token_hash=?").bind(tokenHash).run();
    return null;
  }
  return {id:row.id, email:row.email, name:row.name||"", emailVerified:!!row.email_verified, tokenHash};
}
function isAdmin(env, user){
  if(!user || !env.ADMIN_EMAIL) return false;
  const email = String(user.email || "").trim().toLowerCase();
  return String(env.ADMIN_EMAIL).split(",").map(e => e.trim().toLowerCase()).filter(Boolean).includes(email);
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
    "CREATE TABLE IF NOT EXISTS email_codes(id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER NOT NULL,code_hash TEXT NOT NULL,expires_at INTEGER NOT NULL,used INTEGER NOT NULL DEFAULT 0,created_at INTEGER NOT NULL)",
  ];
  for(const q of stmts) await env.DB.prepare(q).run();
  const cols=[
    ["submissions","category","TEXT DEFAULT 'other'"],["submissions","icon_url","TEXT DEFAULT ''"],
    ["submissions","screenshot_url","TEXT DEFAULT ''"],["submissions","file_id","INTEGER"],
    ["users","email_verified","INTEGER NOT NULL DEFAULT 0"],["users","google_id","TEXT DEFAULT ''"],
  ];
  for(const [t,c,d] of cols){
    const {results}=await env.DB.prepare(`PRAGMA table_info(${t})`).all();
    if(!results.some(r=>r.name===c)) await env.DB.prepare(`ALTER TABLE ${t} ADD COLUMN ${c} ${d}`).run();
  }
  schemaReady=true;
}
function makeCode(){ return String(100000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 900000)); }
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
          upi: env.UPI_ID ? {id:env.UPI_ID,name:env.UPI_NAME||"AppShelfo"} : null});
      }
      if(path === "/api/auth/google" && req.method==="GET"){
        if(!env.GOOGLE_CLIENT_ID||!env.GOOGLE_CLIENT_SECRET) return err(req,"Google login abhi chalu nahi hai.",501);
        const state=hex(crypto.getRandomValues(new Uint8Array(16)));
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
        if(!user){
          const {hash,salt}=await hashPassword(hex(crypto.getRandomValues(new Uint8Array(24))));
          const res=await env.DB.prepare("INSERT INTO users(email,name,password_hash,salt,created_at,email_verified,google_id) VALUES(?,?,?,?,?,1,?)")
            .bind(email,cleanStr(ud.name,80),hash,salt,now,String(ud.sub||"")).run();
          user={id:res.meta.last_row_id};
        } else {
          await env.DB.prepare("UPDATE users SET email_verified=1,google_id=? WHERE id=?").bind(String(ud.sub||""),user.id).run();
        }
        const token=await createSession(env,user.id);
        return new Response(null,{status:302,headers:{Location:ALLOWED_ORIGIN+"/submit.html","Set-Cookie":sessionCookie(token)}});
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
            // Email service free mein nahi hai: code owner ke admin page par dikhta hai, owner pehchan pakki karke user ko deta hai.
            await env.DB.prepare("INSERT INTO rate_limits(key,count,window_start) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET count=excluded.count,window_start=excluded.window_start")
              .bind("resetcode:"+user.id,Number(code),now).run();
          }
        }
        return json(req,{ok:true,message:"Agar is email se account hai to reset code taiyaar ho gaya hai. Code ke liye AppShelfo owner se sampark karo, phir neeche code daalkar naya password banao."});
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
          await env.DB.prepare("INSERT INTO rate_limits(key,count,window_start) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET count=excluded.count,window_start=excluded.window_start")
            .bind("verifycode:"+user.id,Number(c),now).run();
          return json(req,{ok:true,message:"Pushti code taiyaar hai. Email service abhi nahi hai, isliye code owner ke admin page par dikhega — owner se code lekar yahan daalo."});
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
        if(!FILE_EXTS.includes(ext)) return err(req,"Ye file type nahi chalega. APK, ZIP, PDF, photo, video ya MP3 daalo.");
        if(file.size<=0||file.size>MAX_FILE) return err(req,"File 25 MB se chhoti rakho.");
        const now=Math.floor(Date.now()/1000);
        const res=await env.DB.prepare("INSERT INTO files(user_id,filename,content_type,size,status,created_at) VALUES(?,?,?,?,'pending',?)")
          .bind(user.id,filename,cleanStr(file.type,120),file.size,now).run();
        const fileId=res.meta.last_row_id;
        const buf=new Uint8Array(await file.arrayBuffer()); const CH=400*1024;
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
        const token = await createSession(env,userId);
        return json(req,{ok:true,user:{id:userId,email,name,isAdmin:isAdmin(env,{email})}},200,{ "Set-Cookie": sessionCookie(token) });
      }

      // ---------- Login ----------
      if(path === "/api/login" && req.method==="POST"){
        if(!await rateLimit(env,req,"login",20,3600)) return err(req,"Bahut zyada koshish ho gayi. Thodi der baad phir try karo.",429);
        const b = await readJson(req); if(!b) return err(req,"Galat data bheja gaya.");
        const email = cleanStr(b.email,254).toLowerCase();
        const password = typeof b.password==="string" ? b.password : "";
        if(!validEmail(email) || !password) return err(req,"Email aur password daalo.");
        const user = await env.DB.prepare("SELECT id,email,name,password_hash,salt FROM users WHERE email=?").bind(email).first();
        if(!user) return err(req,"Email ya password galat hai.",401);
        const {hash} = await hashPassword(password, user.salt);
        if(!timingSafeEqual(hash, user.password_hash)) return err(req,"Email ya password galat hai.",401);
        const token = await createSession(env,user.id);
        return json(req,{ok:true,user:{id:user.id,email:user.email,name:user.name||"",isAdmin:isAdmin(env,user)}},200,{ "Set-Cookie": sessionCookie(token) });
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
        return json(req,{ok:true,user:{id:user.id,email:user.email,name:user.name,emailVerified:!!user.emailVerified,isAdmin:isAdmin(env,user)}});
      }

      // ---------- Submit ----------
      if(path === "/api/submit" && req.method==="POST"){
        const user = await getSessionUser(env,req);
        if(!user) return err(req,"Pehle login karo, phir apna app/website daalo.",401);
        if(!await rateLimit(env,req,"submit",20,3600)) return err(req,"Bahut zyada submit ho gaya. Thodi der baad phir try karo.",429);
        const b = await readJson(req); if(!b) return err(req,"Galat data bheja gaya.");
        const name = cleanStr(b.name,100);
        const type = cleanStr(b.type,20).toLowerCase();
        const description = cleanStr(b.description,1000);
        const link = cleanStr(b.link || b.downloadUrl, 2000);
        const icon = cleanStr(b.icon,16) || "📦";
        const category = CATEGORIES.includes(cleanStr(b.category,30).toLowerCase()) ? cleanStr(b.category,30).toLowerCase() : "other";
        const iconUrl = cleanStr(b.iconUrl,2000); const screenshotUrl = cleanStr(b.screenshotUrl,2000);
        const fileId = Number(b.fileId)||null;
        const version = cleanStr(b.version,40);
        const size = cleanStr(b.size,40);
        if(name.length < 2) return err(req,"Naam daalo (kam se kam 2 akshar).");
        if(!TYPES.includes(type)) return err(req,"Type chuno: app, website, file, photo, video ya link.");
        if(description.length < 10) return err(req,"Varnan thoda bada likho (kam se kam 10 akshar) taaki log samjhein ye kya hai.");
        if(iconUrl && !validHttpUrl(iconUrl)) return err(req,"Icon photo ka sahi link daalo.");
        if(screenshotUrl && !validHttpUrl(screenshotUrl)) return err(req,"Screenshot ka sahi link daalo.");
        let finalLink = link;
        if(fileId){
          const f=await env.DB.prepare("SELECT id,filename,size FROM files WHERE id=? AND user_id=?").bind(fileId,user.id).first();
          if(!f) return err(req,"Upload ki hui file nahi mili. Phir se upload karo.");
          finalLink = url.origin + "/api/files/" + fileId;
        } else if(!validHttpUrl(link)) return err(req,"Sahi link daalo, ya file upload karo.");
        const now = Math.floor(Date.now()/1000);
        const res = await env.DB.prepare(
          "INSERT INTO submissions(user_id,name,type,description,link,icon,version,size,status,created_at,category,icon_url,screenshot_url,file_id) VALUES(?,?,?,?,?,?,?,?,'pending',?,?,?,?,?)"
        ).bind(user.id,name,type,description,finalLink,icon,version,size,now,category,iconUrl,screenshotUrl,fileId).run();
        return json(req,{ok:true,id:res.meta.last_row_id,status:"pending",
          message:"Mil gaya! Owner ke approve karte hi ye shelf par dikhega."});
      }

      // ---------- My submissions ----------
      if(path === "/api/my-submissions" && req.method==="GET"){
        const user = await getSessionUser(env,req);
        if(!user) return err(req,"Login nahi hai.",401);
        const {results} = await env.DB.prepare(
          "SELECT id,name,type,category,description,link,icon,icon_url,screenshot_url,file_id,version,size,status,created_at FROM submissions WHERE user_id=? ORDER BY created_at DESC LIMIT 100"
        ).bind(user.id).all();
        return json(req,{ok:true,submissions:results});
      }

      // ---------- Approved (public) ----------
      if(path === "/api/approved" && req.method==="GET"){
        const {results} = await env.DB.prepare(
          "SELECT s.id,s.name,s.type,s.category,s.description,s.link,s.icon,s.icon_url,s.screenshot_url,s.file_id,s.version,s.size,s.created_at,u.name AS owner_name FROM submissions s JOIN users u ON u.id=s.user_id WHERE s.status='approved' ORDER BY s.created_at DESC LIMIT 200"
        ).all();
        const stats = await itemStats(env, results.map(r=>"user-"+r.id));
        const items = results.map(r=>({
          id:"user-"+r.id, name:r.name, type:r.type, category:r.category||"other", description:r.description,
          downloadUrl:r.link, icon:r.icon||"📦", iconUrl:r.icon_url||"", screenshotUrl:r.screenshot_url||"",
          version:r.version||"", size:r.size||"", badge:"", installSteps:[], permissions:[], ownerName:r.owner_name||"",
          downloads:stats["user-"+r.id]?.downloads||0, ratingAvg:stats["user-"+r.id]?.ratingAvg||0, ratingCount:stats["user-"+r.id]?.ratingCount||0
        }));
        return json(req,{ok:true,items});
      }

      // ---------- Admin ----------
      if(path.startsWith("/api/admin/")){
        const user = await getSessionUser(env,req);
        if(!user) return err(req,"Login nahi hai.",401);
        if(!isAdmin(env,user)) return err(req,"Ye sirf owner ke liye hai.",403);

        if(path === "/api/admin/pending" && req.method==="GET"){
          const {results} = await env.DB.prepare(
            "SELECT s.id,s.name,s.type,s.category,s.description,s.link,s.icon,s.icon_url,s.screenshot_url,s.file_id,s.version,s.size,s.status,s.created_at,u.email AS user_email,u.name AS user_name FROM submissions s JOIN users u ON u.id=s.user_id WHERE s.status='pending' ORDER BY s.created_at ASC LIMIT 200"
          ).all();
          return json(req,{ok:true,submissions:results});
        }
        if(path === "/api/admin/all" && req.method==="GET"){
          const {results} = await env.DB.prepare(
            "SELECT s.id,s.name,s.type,s.category,s.description,s.link,s.icon,s.icon_url,s.screenshot_url,s.file_id,s.version,s.size,s.status,s.created_at,u.email AS user_email,u.name AS user_name FROM submissions s JOIN users u ON u.id=s.user_id ORDER BY s.created_at DESC LIMIT 200"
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
