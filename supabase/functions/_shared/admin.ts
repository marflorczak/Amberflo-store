// PostgREST weryfikuje JWT użytkownika. Nie używaj tu klienta service_role.
export async function requireAdmin(req: Request): Promise<boolean> {
  const authorization = req.headers.get("authorization");
  if (!authorization || !/^Bearer \S+$/i.test(authorization)) return false;
  const response = await fetch(Deno.env.get("SUPABASE_URL")! + "/rest/v1/rpc/admin_activity", {
    method: "POST",
    headers: {
      apikey: Deno.env.get("SUPABASE_ANON_KEY")!,
      Authorization: authorization,
      "Content-Type": "application/json",
    },
    body: "{}",
  });
  return response.ok && (await response.json()) === true;
}
