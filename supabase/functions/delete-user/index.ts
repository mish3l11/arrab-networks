import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const allowedOrigins = new Set([
  "https://arrabnet.com",
  "https://www.arrabnet.com",
  "http://127.0.0.1:5500",
  "http://localhost:5500",
]);

function corsHeaders(origin: string | null) {
  const allowedOrigin = origin && allowedOrigins.has(origin)
    ? origin
    : "https://arrabnet.com";
  return {
    "Access-Control-Allow-Origin": allowedOrigin,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}

function json(body: Record<string, unknown>, status: number, headers: HeadersInit) {
  return Response.json(body, { status, headers });
}

Deno.serve(async (request) => {
  const origin = request.headers.get("origin");
  const headers = corsHeaders(origin);

  if (request.method === "OPTIONS") {
    return new Response("ok", { headers });
  }
  if (request.method !== "POST") {
    return json({ error: "Method not allowed" }, 405, headers);
  }
  if (origin && !allowedOrigins.has(origin)) {
    return json({ error: "Origin not allowed" }, 403, headers);
  }

  const authorization = request.headers.get("authorization") || "";
  const token = authorization.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) {
    return json({ error: "يجب تسجيل الدخول بحساب مدير." }, 401, headers);
  }

  let payload: { userId?: unknown };
  try {
    payload = await request.json();
  } catch {
    return json({ error: "بيانات الطلب غير صالحة." }, 400, headers);
  }

  const targetId = typeof payload.userId === "string" ? payload.userId : "";
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(targetId)) {
    return json({ error: "معرّف المستخدم غير صالح." }, 400, headers);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) {
    console.error("Delete-user function is missing Supabase server credentials.");
    return json({ error: "خدمة حذف الحساب غير مهيأة على الخادم." }, 503, headers);
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const { data: authResult, error: authError } = await adminClient.auth.getUser(token);
  const caller = authResult?.user;
  if (authError || !caller) {
    return json({ error: "انتهت صلاحية الجلسة. سجّل الدخول مجددًا." }, 401, headers);
  }
  if (caller.id === targetId) {
    return json({ error: "لا يمكن حذف حساب المدير المستخدم حاليًا." }, 400, headers);
  }

  const { data: callerProfile, error: callerProfileError } = await adminClient
    .from("users")
    .select("is_admin")
    .eq("auth_id", caller.id)
    .maybeSingle();
  if (callerProfileError) {
    console.error("Could not verify administrator profile:", callerProfileError.message);
    return json({ error: "تعذر التحقق من صلاحيات المدير." }, 500, headers);
  }
  if (callerProfile?.is_admin !== true) {
    return json({ error: "ليس لديك صلاحية حذف المستخدمين." }, 403, headers);
  }

  const { data: targetProfile, error: targetProfileError } = await adminClient
    .from("users")
    .select("is_admin")
    .eq("auth_id", targetId)
    .maybeSingle();
  if (targetProfileError) {
    console.error("Could not load target profile:", targetProfileError.message);
    return json({ error: "تعذر العثور على ملف المستخدم." }, 500, headers);
  }
  if (!targetProfile) {
    return json({ error: "المستخدم غير موجود." }, 404, headers);
  }
  if (targetProfile.is_admin === true) {
    return json({ error: "لا يمكن حذف حساب مدير من هذه الواجهة." }, 403, headers);
  }

  const { error: deleteAuthError } = await adminClient.auth.admin.deleteUser(targetId);
  if (deleteAuthError) {
    console.error("Auth user deletion failed:", deleteAuthError.message);
    return json({ error: "تعذر حذف حساب المصادقة. راجع سجل دالة Supabase." }, 502, headers);
  }

  const { error: deleteProfileError } = await adminClient
    .from("users")
    .delete()
    .eq("auth_id", targetId);
  if (deleteProfileError) {
    console.error("Profile cleanup failed after Auth deletion:", deleteProfileError.message);
    return json({
      deleted: true,
      warning: "حُذف حساب تسجيل الدخول، لكن بقي سجل الملف الشخصي. احذف الصف يدويًا أو راجع إعدادات المفتاح الأجنبي.",
    }, 200, headers);
  }

  return json({ deleted: true }, 200, headers);
});