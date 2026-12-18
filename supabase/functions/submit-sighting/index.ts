
import { withSupabase } from "npm:@supabase/server";

const allowedOrigin = (origin: string | null) => {
  if (!origin) return false;
  try {
    const u = new URL(origin);
    if (u.protocol !== "https:") return false;
    if (u.hostname === "floridaflamingowg.org" || u.hostname === "www.floridaflamingowg.org") return true;
    return u.hostname.endsWith(".vercel.app") && u.hostname.startsWith("florida-flamingo-working-");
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

const coords = (value: string) => {
  const m = value.match(/^\s*(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*$/);
  if (!m) return [null, null] as const;
  const lat = Number(m[1]), lng = Number(m[2]);
  return lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180 ? [lat, lng] as const : [null, null] as const;
};

export default {
  fetch: withSupabase({ auth: "none" }, async (req, ctx) => {
    const origin = req.headers.get("origin");
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(origin) });
    if (req.method !== "POST") return json(origin, { error: "Method not allowed." }, 405);
    if (!allowedOrigin(origin)) return json(origin, { error: "Submission origin could not be verified." }, 403);

    try {
      const data = await req.formData();
      if (text(data, "website")) return json(origin, { error: "Unable to accept this submission." }, 400);
      if (text(data, "kind") !== "sighting") return json(origin, { error: "Invalid submission type." }, 400);

      const name = text(data, "name");
      const email = text(data, "email");
      const date = text(data, "date");
      const time = text(data, "time");
      const location = text(data, "location");
      const count = Number(text(data, "count"));
      const bands = text(data, "bands");
      const consent = data.get("consent") === "on";
      if (!name || name.length > 120) return json(origin, { error: "Enter your name." }, 400);
      if (email && (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254)) return json(origin, { error: "Enter a valid email address." }, 400);
      const parsed = new Date(`${date}T00:00:00Z`);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(+parsed) || parsed.toISOString().slice(0,10) !== date || +parsed > Date.now() + 86400000) return json(origin, { error: "Enter a valid sighting date." }, 400);
      if (!location || location.length > 500) return json(origin, { error: "Enter the sighting location." }, 400);
      if (!Number.isInteger(count) || count < 1 || count > 10000) return json(origin, { error: "Enter a whole number of flamingos between 1 and 10,000." }, 400);
      if (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return json(origin, { error: "Enter a valid local time." }, 400);
      if (!["yes","no","unknown"].includes(bands)) return json(origin, { error: "Select whether bands were visible." }, 400);
      if (!consent) return json(origin, { error: "Please confirm how your information may be used." }, 400);

      const photos = data.getAll("photos").filter((v): v is File => v instanceof File && v.size > 0);
      const types = ["image/jpeg","image/png","image/webp","image/heic","image/heif"];
      if (photos.length > 3 || photos.some(f => f.size > 20 * 1024 * 1024) || photos.some(f => !types.includes(f.type))) {
        return json(origin, { error: "Use up to 3 JPG, PNG, WebP, HEIC, or HEIF photos, up to 20 MB each." }, 400);
      }
      for (const file of photos) if (!(await imageSignatureMatches(file))) return json(origin, { error: "One photograph is not a supported image file." }, 400);

      const [latitude, longitude] = coords(text(data, "coordinates"));
      const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("cf-connecting-ip") || "";
      const ipHash = ip ? await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ip)).then(b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2,"0")).join("")) : null;

      const { data: rows, error: insertError } = await ctx.supabaseAdmin
        .from("sightings")
        .insert({
          observer_name: name,
          observer_email: email || null,
          sighting_date: date,
          sighting_time: time || null,
          location_description: location,
          latitude, longitude,
          flamingo_count: count,
          bands_or_tags: bands === "yes" ? (text(data, "bandDetails") || "Bands/tags visible") : bands,
          behavior: text(data, "behavior") || null,
          notes: text(data, "notes") || null,
          consent_research: true,
          consent_photo_use: data.get("outreach") === "on",
          source_ip_hash: ipHash,
          user_agent: (req.headers.get("user-agent") || "").slice(0, 1000),
        })
        .select("id,reference_no,submitted_at")
        .single();

      if (insertError || !rows) {
        console.error("sighting insert failed", insertError);
        return json(origin, { error: "Your sighting could not be saved. Please try again." }, 502);
      }

      const uploaded: string[] = [];
      try {
        for (let i = 0; i < photos.length; i++) {
          const file = photos[i];
          const ext = file.type === "image/jpeg" ? "jpg" : file.type === "image/png" ? "png" : file.type === "image/webp" ? "webp" : file.type === "image/heic" ? "heic" : "heif";
          const path = `${rows.id}/${String(i+1).padStart(2,"0")}-${crypto.randomUUID()}.${ext}`;
          const { error: uploadError } = await ctx.supabaseAdmin.storage.from("sighting-photos").upload(path, file, { contentType: file.type, upsert: false });
          if (uploadError) throw uploadError;
          uploaded.push(path);
          const { error: metaError } = await ctx.supabaseAdmin.from("sighting_photos").insert({
            sighting_id: rows.id,
            storage_path: path,
            original_filename: file.name.slice(0,500),
            mime_type: file.type,
            size_bytes: file.size,
          });
          if (metaError) throw metaError;
        }
      } catch (err) {
        console.error("photo storage failed", err);
        if (uploaded.length) await ctx.supabaseAdmin.storage.from("sighting-photos").remove(uploaded);
        await ctx.supabaseAdmin.from("sightings").delete().eq("id", rows.id);
        return json(origin, { error: "Your photos could not be stored, so the sighting was not submitted. Please try again." }, 502);
      }

      // Announce only completed submissions, including those with no email.
      // This RPC deduplicates retries and separately checks receipt eligibility.
      for (let attempt=0; attempt<2; attempt++) {
        try {
          const { error } = await ctx.supabaseAdmin.rpc("ffwg_complete_sighting", { p_id: rows.id });
          if (!error) break;
          if (attempt) console.error("sighting notification failed", error.code);
        } catch {
          if (attempt) console.error("sighting notification unavailable");
        }
      }
      return json(origin, { reference: `FFWG-${new Date(rows.submitted_at).getUTCFullYear()}-${String(rows.reference_no).padStart(5,"0")}` }, 200);
    } catch (err) {
      console.error("unexpected submission error", err);
      return json(origin, { error: "Your submission could not be saved. Please check your entries and try again." }, 502);
    }
  }),
};
