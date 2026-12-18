
import { withSupabase } from "npm:@supabase/server";

type AdminRole = "owner" | "admin" | "reviewer";
const allowedStatuses = ["new","reviewing","needs_info","verified","unverified","duplicate","archived"];
const allowedContactStatuses = ["new","reviewing","responded","closed","spam"];

const clean = (v: unknown) => String(v ?? "").trim();
const normEmail = (v: unknown) => clean(v).toLowerCase();

function parseDate(v: unknown) {
  const s = clean(v);
  if (!s) return null;
  let y=0,m=0,d=0;
  let x=s.match(/^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})$/);
  if (x) { y=+x[1]; m=+x[2]; d=+x[3]; }
  else {
    x=s.match(/^(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{2}|\d{4})$/);
    if (!x) return null;
    m=+x[1]; d=+x[2]; y=+x[3]; if(y<100)y+=2000;
  }
  const dt=new Date(Date.UTC(y,m-1,d));
  if(dt.getUTCFullYear()!==y||dt.getUTCMonth()!==m-1||dt.getUTCDate()!==d)return null;
  return dt.toISOString().slice(0,10);
}
function parseTime(v: unknown) {
  const s=clean(v); if(!s)return null;
  let x=s.match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?$/i);
  if(!x)return null;
  let h=+x[1],min=+x[2]; if(min>59)return null;
  const ap=x[3]?.toUpperCase();
  if(ap){if(h<1||h>12)return null;if(ap==="PM"&&h<12)h+=12;if(ap==="AM"&&h===12)h=0;}
  else if(h>23)return null;
  return String(h).padStart(2,"0")+":"+String(min).padStart(2,"0");
}
function num(v: unknown){const s=clean(v);if(!s)return null;const n=Number(s.replace(/,/g,""));return Number.isFinite(n)?n:null;}
function getMapped(row:any[], mapping:Record<string,number>, key:string){const i=mapping[key];return Number.isInteger(i)&&i>=0?row[i]:null;}
function normalizeRow(row:any[],mapping:Record<string,number>){
  const errors:string[]=[]; const warnings:string[]=[];
  const sighting_date=parseDate(getMapped(row,mapping,"sighting_date")); if(!sighting_date)errors.push("Invalid or missing sighting date");
  const location_description=clean(getMapped(row,mapping,"location_description")); if(!location_description)errors.push("Missing location");
  const countRaw=num(getMapped(row,mapping,"flamingo_count")); const flamingo_count=countRaw===null?null:Math.trunc(countRaw);
  if(flamingo_count===null||flamingo_count<1||flamingo_count>10000)errors.push("Invalid flamingo count");
  const latitude=num(getMapped(row,mapping,"latitude")), longitude=num(getMapped(row,mapping,"longitude"));
  if(latitude!==null&&(latitude < -90||latitude>90))errors.push("Invalid latitude");
  if(longitude!==null&&(longitude < -180||longitude>180))errors.push("Invalid longitude");
  const observer_email=normEmail(getMapped(row,mapping,"observer_email"));
  if(observer_email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(observer_email))warnings.push("Observer email format looks unusual");
  const legacy_id=clean(getMapped(row,mapping,"legacy_id"))||null;
  return {
    valid:errors.length===0, errors,warnings,
    data:{
      sighting_date, sighting_time:parseTime(getMapped(row,mapping,"sighting_time")),
      location_description, flamingo_count,
      latitude, longitude,
      bands_or_tags:clean(getMapped(row,mapping,"bands_or_tags"))||null,
      behavior:clean(getMapped(row,mapping,"behavior"))||null,
      notes:clean(getMapped(row,mapping,"notes"))||null,
      observer_name:clean(getMapped(row,mapping,"observer_name"))||"Historical import",
      observer_email:observer_email||null,
      legacy_id
    }
  };
}
async function adminIdentity(ctx:any){
  const email=normEmail(ctx.userClaims?.email);
  if(!email)return null;
  const {data,error}=await ctx.supabaseAdmin.from("admin_allowlist").select("email,role,active,owner_user_id").eq("email",email).eq("active",true).maybeSingle();
  if(error||!data)return null;
  const subject=ctx.jwtClaims?.sub ?? ctx.userClaims?.sub ?? ctx.userClaims?.id;
  if(data.role==="owner"&&(!subject||data.owner_user_id!==subject))return null;
  return {email:data.email,role:data.role as AdminRole,subject};
}
async function existingKeys(ctx:any){
  const {data}=await ctx.supabaseAdmin.from("sightings").select("sighting_date,location_description,flamingo_count,legacy_id,source").limit(10000);
  const composite=new Set<string>(), legacy=new Set<string>();
  for(const r of data||[]){
    composite.add(`${r.sighting_date}|${String(r.location_description||"").trim().toLowerCase()}|${r.flamingo_count}`);
    if(r.legacy_id)legacy.add(`${r.source}|${r.legacy_id}`);
  }
  return {composite,legacy};
}
function csvSafe(v:unknown){const s=String(v??"");return /[",\n]/.test(s)?`"${s.replace(/"/g,'""')}"`:s;}

export default {
  fetch: withSupabase({ auth: "user" }, async (req, ctx) => {
    if(req.method==="OPTIONS")return new Response(null,{status:204,headers:{"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization,content-type","Access-Control-Allow-Methods":"POST, OPTIONS"}});
    const admin=await adminIdentity(ctx);
    if(!admin)return Response.json({error:"Not authorized."},{status:403});
    if(req.method!=="POST")return Response.json({error:"Method not allowed."},{status:405});
    try{
      const body=await req.json(); const action=clean(body.action);
      if(action==="me"){
        const {data,error}=await ctx.supabaseAdmin.from("ffwg_mail_settings").select("enabled_at").maybeSingle();
        // If the setting cannot be read, require a preview before status changes.
        const observerMailEnabled=!!error||!data||!!(data.enabled_at&&Date.parse(data.enabled_at)<=Date.now());
        return Response.json({email:admin.email,role:admin.role,observerMailEnabled});
      }

      if(action==="requestEmailChange"){
        const email=normEmail(body.email);
        if(email===admin.email||email.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)){
          return Response.json({error:"Enter a different, valid email address."},{status:400});
        }
        const {data:existing,error}=await ctx.supabaseAdmin.from("admin_allowlist")
          .select("email").eq("email",email).maybeSingle();
        if(error)throw error;
        if(existing)return Response.json({error:"That address is unavailable. Contact the FFWG site owner for help."},{status:409});

        // Use the member's token, never an administrative email override.
        // Supabase Auth retains the old address until confirmation is complete.
        const url=Deno.env.get("SUPABASE_URL"),key=Deno.env.get("SUPABASE_ANON_KEY");
        const authorization=req.headers.get("authorization");
        if(!url||!key||!authorization)throw new Error("Missing Auth configuration");
        const redirect=encodeURIComponent("https://floridaflamingowg.org/admin");
        const response=await fetch(url+"/auth/v1/user?redirect_to="+redirect,{
          method:"PUT",headers:{apikey:key,Authorization:authorization,"Content-Type":"application/json"},
          body:JSON.stringify({email})
        });
        if(response.status===401)return Response.json({error:"Sign in again to change your email."},{status:401});
        if(response.status===429)return Response.json({error:"Please wait a few minutes before trying again."},{status:429});
        if(!response.ok)return Response.json({error:"Could not request this change. Check the address or contact the FFWG site owner."},{status:400});
        const user=await response.json();
        if(normEmail(user.new_email)!==email&&normEmail(user.email)!==email){
          return Response.json({error:"That address is unavailable. Contact the FFWG site owner for help."},{status:409});
        }
        return Response.json({ok:true,confirmed:normEmail(user.email)===email});
      }

      if(action==="listAdmins"){
        if(admin.role!=="owner")return Response.json({error:"User access is restricted to the owner."},{status:403});
        const {data,error}=await ctx.supabaseAdmin.from("admin_allowlist").select("email,role,active,added_at").order("email",{ascending:true});
        if(error)throw error;
        return Response.json({rows:data||[]});
      }

      if(action==="addAdmin"||action==="updateAdmin"){
        if(admin.role!=="owner")return Response.json({error:"User access is restricted to the owner."},{status:403});
        const email=normEmail(body.email),role=clean(body.role),adding=action==="addAdmin";
        if(email===admin.email)return Response.json({error:"Owner access cannot be changed here."},{status:400});
        if(email.length>254||!/^[a-z0-9_+.%'-]+@[a-z0-9-]+(?:[.][a-z0-9-]+)+$/.test(email)
          ||!["admin","reviewer"].includes(role)||(!adding&&typeof body.active!=="boolean")){
          return Response.json({error:"Choose an admin or reviewer and a valid email address."},{status:400});
        }
        // Use the caller's client. The database independently compares auth.uid()
        // with the pinned owner, regardless of any values supplied in the request.
        const {error}=await ctx.supabase.rpc("ffwg_manage_access",{
          p_create:adding,p_email:email,p_role:role,p_active:adding||body.active
        });
        if(error?.code==="23505")return Response.json({error:"This address is already listed. Edit its existing entry below."},{status:409});
        if(error?.code==="P0002")return Response.json({error:"Member not found. Refresh the list."},{status:404});
        if(error?.code==="42501")return Response.json({error:"Only the site owner can manage access."},{status:403});
        if(error?.code==="22023")return Response.json({error:"Invalid access change."},{status:400});
        if(error)throw error;
        return Response.json({ok:true});
      }

      if(action==="previewObserverMail"){
        const event=clean(body.event),id=clean(body.id),message=clean(body.message);
        if(!id&&admin.role!=="owner")return Response.json({error:"Only the owner can review sample emails."},{status:403});
        if(!["submitted","reviewing","needs_info","verified","unverified"].includes(event)
          ||message.length>800||(event==="submitted"&&(id||message))){
          return Response.json({error:"Invalid email preview."},{status:400});
        }
        const {data,error}=await ctx.supabaseAdmin.rpc("ffwg_preview_observer_mail",{
          p_event:event,p_id:id||null,p_message:message||null
        });
        if(error)throw error;
        if(!data)return Response.json({error:"Sighting not found."},{status:404});
        return Response.json(data);
      }

      if(action==="teamInbox"){
        if(!admin.subject)return Response.json({error:"Sign in again to view notifications."},{status:403});
        const find=clean(body.find),read=clean(body.read);
        const uuid=/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
        if((find&&!uuid.test(find))||(read&&!uuid.test(read)))return Response.json({error:"Invalid notification."},{status:400});
        const {data,error}=await ctx.supabaseAdmin.rpc("ffwg_team_inbox",{
          p_user:admin.subject,p_actor:admin.email,p_find:find||null,p_read:read||null
        });
        if(error)throw error;
        return Response.json(data);
      }

      if(action==="listContactInquiries"){
        // A list read is never an inquiry view. Keep older clients usable during rollout.
        const columns=body.summaryOnly===true?"id,reference_no,submitted_at,name,topic,status":
          "id,reference_no,submitted_at,name,email,topic,message,status,internal_notes";
        let query=ctx.supabaseAdmin.from("contact_inquiries").select(columns).order("submitted_at",{ascending:false}).limit(500);
        if(clean(body.id))query=query.eq("id",clean(body.id));
        const {data,error}=await query;
        if(error)throw error;
        const rows=data||[];
        if(!rows.length||body.summaryOnly!==true)return Response.json({rows});
        const {data:activity,error:lookupError}=await ctx.supabaseAdmin.rpc("ffwg_inquiry_activity",{
          p_ids:rows.map((row:any)=>row.id)
        });
        if(lookupError)return Response.json({rows,activityUnavailable:true});
        const byId=new Map((activity||[]).map((a:any)=>[a.inquiry_id,a] as const));
        return Response.json({rows:rows.map((row:any)=>({...row,activity:byId.get(row.id)}))});
      }

      if(action==="viewContactInquiry"||action==="updateContactInquiry"){
        const viewing=action==="viewContactInquiry";
        const id=clean(body.id),status=clean(body.status),notes=clean(body.internal_notes);
        if(!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)||
            (!viewing&&(!allowedContactStatuses.includes(status)||notes.length>10000))){
          return Response.json({error:"Invalid inquiry request."},{status:400});
        }
        const {data,error}=await ctx.supabaseAdmin.rpc("ffwg_review_inquiry",{
          p_id:id,p_actor:admin.email,p_action:viewing?"view":"save",
          p_status:viewing?null:status,p_notes:viewing?null:notes,
          p_revision:viewing||body.revision==null?null:clean(body.revision)
        });
        if(error?.code==="42501")return Response.json({error:"Not authorized."},{status:403});
        if(error)throw error;
        if(!data)return Response.json({error:"Inquiry not found."},{status:404});
        if(data.conflict)return Response.json({error:"A teammate updated this inquiry. Copy any notes you want to keep, then collapse and reopen it to see the latest version."},{status:409});
        return Response.json({ok:true,row:data});
      }

      if(action==="listSightings"){
        let q=ctx.supabaseAdmin.from("sightings").select("id,reference_no,submitted_at,observer_name,observer_email,sighting_date,sighting_time,location_description,latitude,longitude,flamingo_count,bands_or_tags,behavior,notes,consent_research,consent_photo_use,status,internal_notes,source,legacy_id,import_batch_id,sighting_photos(id,storage_path,original_filename,mime_type,size_bytes),followups:ffwg_followups(id,submitted_at,message,photos)").order("sighting_date",{ascending:false}).limit(500);
        const status=clean(body.status),source=clean(body.source),search=clean(body.search).replace(/[,()]/g," ").slice(0,80);
        if(clean(body.id))q=q.eq("id",clean(body.id));
        if(status)q=q.eq("status",status); if(source)q=q.eq("source",source);
        if(search)q=q.or(`observer_name.ilike.%${search}%,location_description.ilike.%${search}%,notes.ilike.%${search}%`);
        const {data,error}=await q; if(error)throw error;
        const rows=data||[];
        if(!rows.length)return Response.json({rows});
        const {data:activity,error:lookupError}=await ctx.supabaseAdmin.rpc("ffwg_sighting_activity",{
          p_ids:rows.map((row:any)=>row.id)
        });
        // Do not hide reports if review history is temporarily unavailable.
        if(lookupError){
          console.error("Sighting activity unavailable",lookupError.code);
          return Response.json({rows,activityUnavailable:true});
        }
        const byId=new Map((activity||[]).map((a:any)=>[a.sighting_id,a] as const));
        return Response.json({rows:rows.map((row:any)=>({...row,activity:byId.get(row.id)}))});
      }

      if(action==="updateSighting"){
        const id=clean(body.id),status=clean(body.status),internal_notes=clean(body.internal_notes).slice(0,10000);
        if(!id||!allowedStatuses.includes(status))return Response.json({error:"Invalid update."},{status:400});
        const message=clean(body.observer_message);
        if(message&&(message.length>800||!["reviewing","needs_info","verified","unverified"].includes(status)))
          return Response.json({error:"Invalid observer message."},{status:400});
        const {data,error}=await ctx.supabaseAdmin.rpc("ffwg_review_sighting",{
          ...(message?{p_message:message}:{}),
          p_id:id,p_actor:admin.email,p_action:"status_and_notes",p_status:status,p_notes:internal_notes
        });
        if(error)throw error;
        if(!data)return Response.json({error:"Sighting not found."},{status:404});
        return Response.json({ok:true,...data});
      }

      if(action==="photoUrl"){
        const path=clean(body.path); if(!path)return Response.json({error:"Missing photo path."},{status:400});
        const {data,error}=await ctx.supabaseAdmin.storage.from("sighting-photos").createSignedUrl(path,600); if(error)throw error;
        return Response.json({url:data.signedUrl});
      }

      if(action==="deleteSighting"){
        if(admin.role==="reviewer")return Response.json({error:"Delete requires an admin role."},{status:403});
        const id=clean(body.id); if(!id)return Response.json({error:"Missing sighting id."},{status:400});
        const {data:photoRows,error:photoLookupError}=await ctx.supabaseAdmin.from("sighting_photos").select("storage_path").eq("sighting_id",id);
        if(photoLookupError)throw photoLookupError;
        const {data:followups,error:followupError}=await ctx.supabaseAdmin.from("ffwg_followups").select("photos").eq("sighting_id",id);
        if(followupError)throw followupError;
        const paths=[...(photoRows||[]),...(followups||[]).flatMap((f:any)=>f.photos||[])]
          .map((p:any)=>p.storage_path).filter(Boolean);
        if(paths.length){
          const {error:storageError}=await ctx.supabaseAdmin.storage.from("sighting-photos").remove(paths);
          if(storageError)throw storageError;
        }
        const {error:deleteError}=await ctx.supabaseAdmin.from("sightings").delete().eq("id",id);
        if(deleteError)throw deleteError;
        await ctx.supabaseAdmin.from("admin_audit_log").insert({admin_email:admin.email,action:"delete_sighting",entity_type:"sighting",entity_id:id,details:{photo_count:paths.length}});
        return Response.json({ok:true,deletedPhotos:paths.length});
      }

      if(action==="listImports"){
        if(admin.role==="reviewer")return Response.json({error:"Importer access requires an admin role."},{status:403});
        const {data,error}=await ctx.supabaseAdmin.from("sighting_import_batches").select("*").order("created_at",{ascending:false}).limit(100); if(error)throw error;
        return Response.json({rows:data||[]});
      }

      if(action==="validateImport"||action==="commitImport"){
        if(admin.role==="reviewer")return Response.json({error:"Importer access requires an admin role."},{status:403});
        const rows=Array.isArray(body.rows)?body.rows:[], mapping=body.mapping||{};
        if(rows.length<1||rows.length>5000)return Response.json({error:"Import must contain between 1 and 5,000 data rows."},{status:400});
        for(const reqKey of ["sighting_date","location_description","flamingo_count"])if(!Number.isInteger(mapping[reqKey]))return Response.json({error:`Map the required field: ${reqKey}`},{status:400});
        const existing=await existingKeys(ctx); const fileComposite=new Set<string>(),fileLegacy=new Set<string>();
        const results=rows.map((row:any[],index:number)=>{
          const r=normalizeRow(row,mapping); let duplicate=false;
          if(r.valid){
            const k=`${r.data.sighting_date}|${r.data.location_description.trim().toLowerCase()}|${r.data.flamingo_count}`;
            const lk=r.data.legacy_id?`spreadsheet_import|${r.data.legacy_id}`:null;
            if(existing.composite.has(k)||fileComposite.has(k)||(lk&&(existing.legacy.has(lk)||fileLegacy.has(lk)))){duplicate=true;r.errors.push("Possible duplicate");r.valid=false;}
            else {fileComposite.add(k);if(lk)fileLegacy.add(lk);}
          }
          return {row:index+2,valid:r.valid,duplicate,errors:r.errors,warnings:r.warnings,data:r.data};
        });
        const valid=results.filter((r:any)=>r.valid), rejected=results.length-valid.length;
        if(action==="validateImport")return Response.json({summary:{total:results.length,valid:valid.length,rejected},preview:results.slice(0,100)});

        if(valid.length===0)return Response.json({error:"No valid rows to import."},{status:400});
        const filename=clean(body.filename).slice(0,500)||"import.xlsx",source_label=clean(body.sourceLabel).slice(0,500)||null;
        const {data:batch,error:batchError}=await ctx.supabaseAdmin.from("sighting_import_batches").insert({
          filename,source_label,imported_by:admin.email,status:"validated",rows_total:results.length,rows_valid:valid.length,rows_rejected:rejected,mapping,
          warnings:results.filter((r:any)=>!r.valid||r.warnings.length).slice(0,200)
        }).select("id").single(); if(batchError)throw batchError;
        const payload=valid.map((r:any)=>({...r.data,source:"spreadsheet_import",import_batch_id:batch.id,imported_at:new Date().toISOString(),imported_by:admin.email,status:"new",consent_research:true,consent_photo_use:false}));
        for(let i=0;i<payload.length;i+=500){const {error}=await ctx.supabaseAdmin.from("sightings").insert(payload.slice(i,i+500));if(error){await ctx.supabaseAdmin.from("sightings").delete().eq("import_batch_id",batch.id);await ctx.supabaseAdmin.from("sighting_import_batches").update({status:"failed"}).eq("id",batch.id);throw error;}}
        await ctx.supabaseAdmin.from("sighting_import_batches").update({status:"imported",rows_imported:payload.length,completed_at:new Date().toISOString()}).eq("id",batch.id);
        await ctx.supabaseAdmin.from("admin_audit_log").insert({admin_email:admin.email,action:"import_sightings",entity_type:"import_batch",entity_id:batch.id,details:{filename,rows_imported:payload.length}});
        return Response.json({ok:true,batchId:batch.id,imported:payload.length,rejected});
      }

      if(action==="rollbackImport"){
        if(admin.role==="reviewer")return Response.json({error:"Rollback requires an admin role."},{status:403});
        const id=clean(body.id); if(!id)return Response.json({error:"Missing batch id."},{status:400});
        const {data:batch}=await ctx.supabaseAdmin.from("sighting_import_batches").select("status").eq("id",id).maybeSingle();
        if(!batch||batch.status!=="imported")return Response.json({error:"This import cannot be rolled back."},{status:400});
        const {error}=await ctx.supabaseAdmin.from("sightings").delete().eq("import_batch_id",id);if(error)throw error;
        await ctx.supabaseAdmin.from("sighting_import_batches").update({status:"rolled_back",completed_at:new Date().toISOString()}).eq("id",id);
        await ctx.supabaseAdmin.from("admin_audit_log").insert({admin_email:admin.email,action:"rollback_import",entity_type:"import_batch",entity_id:id});
        return Response.json({ok:true});
      }

      if(action==="exportSightings"){
        const {data,error}=await ctx.supabaseAdmin.from("sightings").select("reference_no,sighting_date,sighting_time,location_description,latitude,longitude,flamingo_count,bands_or_tags,behavior,notes,status,source,legacy_id,observer_name,observer_email,submitted_at").order("sighting_date",{ascending:false}).limit(10000);if(error)throw error;
        const headers=["reference_no","sighting_date","sighting_time","location_description","latitude","longitude","flamingo_count","bands_or_tags","behavior","notes","status","source","legacy_id","observer_name","observer_email","submitted_at"];
        const csv=[headers.join(","),...(data||[]).map((r:any)=>headers.map(h=>csvSafe(r[h])).join(","))].join("\n");
        return Response.json({filename:`ffwg-sightings-${new Date().toISOString().slice(0,10)}.csv`,csv});
      }

      return Response.json({error:"Unknown action."},{status:400});
    }catch(error){console.error("admin api error",error);return Response.json({error:"Admin request failed."},{status:500});}
  })
};
