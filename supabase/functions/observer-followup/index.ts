
import { withSupabase } from "npm:@supabase/server";

const allowedOrigin = (origin: string | null) => {
  if (!origin) return false;
  try {
    const u = new URL(origin);
    if (u.protocol !== "https:") return false;
    if (u.hostname === "floridaflamingowg.org" || u.hostname === "www.floridaflamingowg.org") return true;
    return false;
  } catch { return false; }
};

const cors = (origin: string | null) => ({
  "Access-Control-Allow-Origin": allowedOrigin(origin) ? origin! : "https://floridaflamingowg.org",
  "Vary": "Origin",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type",
  "Cache-Control": "no-store",
});

const json = (origin: string | null, body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors(origin), "Content-Type": "application/json" } });

const text = (data: FormData, key: string) => {
  const v = data.get(key);
  return typeof v === "string" ? v.trim() : "";
};

const imageSignatureMatches = async (file: File) => {
  const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  if (file.type === "image/jpeg") return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if (file.type === "image/png") return bytes.slice(0,8).join(",") === "137,80,78,71,13,10,26,10";
  if (file.type === "image/webp") return new TextDecoder().decode(bytes.slice(0,4)) === "RIFF" && new TextDecoder().decode(bytes.slice(8,12)) === "WEBP";
  if (file.type === "image/heic" || file.type === "image/heif") return new TextDecoder().decode(bytes.slice(4,12)).includes("ftyp");
  return false;
};

const types = new Map([
  ["image/jpeg","jpg"], ["image/png","png"], ["image/webp","webp"],
  ["image/heic","heic"], ["image/heif","heif"],
]);
const maxBytes = 10*1024*1024;

// The private link is the only credential. Never accept an email address,
// sighting ID, file path or message recipient from the client.
export default {
  fetch: withSupabase({auth:"none"}, async (req,ctx)=>{
    const origin=req.headers.get("origin");
    if(req.method==="OPTIONS")return new Response(null,{status:204,headers:cors(origin)});
    if(!allowedOrigin(origin)||req.method!=="POST")return json(origin,{error:"Open your private link on the FFWG website."},403);
    const closed=()=>json(origin,{error:"This link has expired or was already used. Please use the link in your latest email or contact the team."},410);
    if(Number(req.headers.get("content-length"))>3*maxBytes+100000)return json(origin,{error:"Upload up to three photos, 10 MB each."},413);
    const db=ctx.supabaseAdmin;
    const uploaded:string[]=[];
    const cleanUp=async()=>{
      if(uploaded.length)await db.storage.from("sighting-photos").remove(uploaded);
    };
    let saving=false;
    try{
      const data=await req.formData();
      const token=text(data,"token"),requestId=text(data,"request");
      if(!/^[a-f0-9]{64}$/.test(token)||!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(requestId)||text(data,"website"))return closed();
      const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(token));
      const params={p_hash:Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join(""),p_request:requestId};
      const {data:status,error}=await db.rpc("ffwg_followup_status",params);
      if(error)throw error;
      if(status==="saved")return json(origin,{ok:true},200);
      if(status!=="ready")return closed();
      if(text(data,"mode")==="check")return json(origin,{ready:true},200);
      const message=text(data,"message");
      const files=data.getAll("photos").filter((v):v is File=>v instanceof File&&v.size>0);
      if(!message&&!files.length)return json(origin,{error:"Add a message or photo first."},400);
      if(message.length>5000||files.length>3||files.some(f=>f.size>maxBytes||!types.has(f.type)))return json(origin,{error:"Use up to 5,000 characters and three photos of up to 10 MB each."},400);
      for(const file of files)if(!await imageSignatureMatches(file))return json(origin,{error:"Please use a JPG, PNG, WebP, HEIC or HEIF photo."},400);
      const photos=[];
      for(const file of files){
        const path="followups/"+requestId+"/"+crypto.randomUUID()+"."+types.get(file.type);
        const {error:uploadError}=await db.storage.from("sighting-photos").upload(path,file,{contentType:file.type,upsert:false});
        if(uploadError)throw uploadError;
        uploaded.push(path);
        photos.push({storage_path:path,original_filename:file.name.slice(0,240),mime_type:file.type,size_bytes:file.size});
      }
      saving=true;
      const {data:result,error:saveError}=await db.rpc("ffwg_save_followup",{...params,p_message:message,p_photos:photos});
      // An ambiguous response may already have committed. The same request ID
      // can confirm a retry without uploading or creating another message.
      if(saveError){
        if(saveError.code&&/^[0-9A-Z]{5}$/.test(saveError.code))await cleanUp();
        throw saveError;
      }
      if(result!=="created")await cleanUp();
      if(result==="closed")return closed();
      if(result!=="created"&&result!=="saved")throw Error("Save unavailable");
      return json(origin,{ok:true},200);
    }catch{
      if(!saving)await cleanUp().catch(()=>{});
      return json(origin,{error:"We couldn’t confirm your update. Please try again."},502);
    }
  })
};
