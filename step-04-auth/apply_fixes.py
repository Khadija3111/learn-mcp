import sys

with open('src/index.ts', 'r', encoding='utf-8') as f:
    content = f.read()

applied = []

# Fix 1: consent GET handler - already applied; skip if present
if 'const rawQuery = request.url.includes("?")' not in content:
    old1 = '''  if (url.pathname === "/consent") {
    const clientId = url.searchParams.get("client_id") || "Unknown";
    const scope = url.searchParams.get("scope") || "";
    const oauthQuery = url.searchParams.get("oauth_query") || ""'''
    new1 = '''  if (request.method === "GET" && url.pathname === "/consent") {
    // Preserve the exact raw query string so Better Auth's HMAC signature validates when we round-trip it back on submit. Never reconstruct via URLSearchParams — re-encoding changes '+' / '%20' and breaks the sig.
    const rawQuery = request.url.includes("?") ? request.url.split("?")[1] : "";
    const params = new URLSearchParams(rawQuery);
    const clientId = params.get("client_id") || "Unknown";
    const scope = params.get("scope") || "";
    const redirectUri = params.get("redirect_uri") || "";
    const state = params.get("state") || ""'''
    if old1 not in content:
        print("FAIL: old1 not found")
        sys.exit(1)
    content = content.replace(old1, new1, 1)
    applied.append("fix1")
else:
    applied.append("fix1-skipped(already present)")

# Fix 2: consent form + script
old2 = '''  <form method="POST" action="/consent">
    <input type="hidden" name="oauth_query" value="${oauthQuery}" />
    <div class="btn-group">
      <button type="submit" name="accept" value="true" class="btn-approve">Allow</button>
      <button type="submit" name="accept" value="false" class="btn-deny">Deny</button>
    </div>
  </form>
</body>
</html>`, {
      status: 200,
      headers: { "Content-Type": "text/html" }
    });'''
new2 = '''  <form id="consentForm" action="/consent">
    <input type="hidden" name="oauth_query" value="${escapeHtml(rawQuery)}" />
    <div class="btn-group" id="btnGroup">
      <button type="submit" name="accept" value="true" class="btn-approve">Allow</button>
      <button type="submit" name="accept" value="false" class="btn-deny">Deny</button>
    </div>
  </form>
  <script>
    // oauthQuery is the raw, unsigned OAuth query that Better Auth signed when
    // it redirected here. Pass it back verbatim so Better Auth's HMAC validates.
    const oauthQuery = ${JSON.stringify(rawQuery)};
    // FormData does not include buttons, so capture which button was clicked.
    const btnGroup = document.getElementById('btnGroup');
    btnGroup.addEventListener('click', (e) => {
      if (e.target.classList.contains('btn-approve')) {
        btnGroup.dataset.accept = 'true';
      } else if (e.target.classList.contains('btn-deny')) {
        btnGroup.dataset.accept = 'false';
      }
    });
    document.getElementById('consentForm').addEventListener('submit', async (e) => {
      e.preventDefault;
      const accept = btnGroup.dataset.accept === 'true';
      const body = { accept, ...(oauthQuery ? { oauth_query: oauthQuery } : {}) };
      const res = await fetch('/consent', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Origin': window.location.origin
        },
        credentials: 'include',
        body: JSON.stringify(body)
      });
      if (res.redirected) {
        location.href = res.url;
        return;
      }
      try {
        const data = await res.json();
        if (data.redirect && data.url) {
          location.href = data.url;
          return;
        }
        if (data.error || data.error_description) {
          alert('Consent failed: ' + (data.error || data.error_description));
          return;
        }
      } catch {
        // not JSON
      }
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        alert('Consent failed: HTTP ' + res.status + (text ? ' — ' + text : ''));
        console.error('Consent error', { status: res.status, body: text });
      }
    });
  </script>
</body>
</html>`, {
      status: 200,
      headers: { "Content-Type": "text/html" }
    });'''
if old2 not in content:
    print("FAIL: old2 not found")
    sys.exit(1)
content = content.replace(old2, new2, 1)
applied.append("fix2")

# Fix 3: POST /consent handler
old3 = '''  // Handle POST /consent (Better Auth OAuth consent endpoint)
  if (request.method === "POST" && url.pathname === "/consent") {
    const authInstance = createAuth(env, baseURL);
    const formData = await request.formData();
    const accept = formData.get("accept") === "true";
    const oauthQuery = formData.get("oauth_query") as string;

    // Parse the OAuth query string to get client_id, etc.
    const params = new URLSearchParams(oauthQuery);
    const clientId = params.get("client_id") || "";

    // Get user session from cookie
    const cookieHeader = request.headers.get("cookie") || "";

    // Build body manually to avoid URLSearchParams.entries() issue
    const bodyParams: Record<string, string> = { accept: accept.toString() };
    // Use forEach to iterate over URLSearchParams
    params.forEach((value, key) => {
      bodyParams[key] = value;
    });

    // Forward to Better Auth's consent handler
    const consentRequest = new Request(`${baseURL}/oauth2/consent`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "Cookie": cookieHeader,
      },
      body: new URLSearchParams(bodyParams),
    });

    const response = await authInstance.handler(consentRequest);
    return withCORS(response);
  }'''
new3 = '''  // Handle POST /consent (Better Auth OAuth consent endpoint)
  // Better Auth's consent middleware reads `oauth_query` from ctx.body to
  // populate oAuthState, and its endpoint expects an application/json body
  // containing `accept` (and `oauth_query` for the signed query state).
  if (request.method === "POST" && url.pathname === "/consent") {
    const authInstance = createAuth(env, baseURL);
    const bodyParams: Record<string, unknown> = await request.json();
    const accept = bodyParams.accept === true;
    const oauthQuery = bodyParams.oauth_query as string;

    console.error("[CONSENT] accept:", accept, "oauth_query:", oauthQuery?.slice(0, 100));

    // Get user session from cookie
    const cookieHeader = request.headers.get("cookie") || "";

    // Forward to Better Auth's consent handler
    const consentRequest = new Request(`${baseURL}/oauth2/consent`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Cookie": cookieHeader,
        "Origin": baseURL,
      },
      body: JSON.stringify(bodyParams),
    });

    const response = await authInstance.handler(consentRequest);

    // Log the redirect location if Better Auth returns one
    if (response.status >= 300 && response.status < 400) {
      console.error("[CONSENT] redirect to:", response.headers.get("Location"));
    } else {
      const body = await response.clone().text();
      console.error("[CONSENT] response status:", response.status, "body:", body.slice(0, 500));
    }

    return withCORS(response);
  }'''
if old3 not in content:
    print("FAIL: old3 not found")
    sys.exit(1)
content = content.replace(old3, new3, 1)
applied.append("fix3")

# Fix 4: /mcp path -> also accept /
old4 = '''  // Route /mcp through MCP server with auth protection
  if (url.pathname === "/mcp") {
    const authInstance = createAuth(env, baseURL);
    const expectedAud = `${baseURL}/mcp';'''
new4 = '''  // Route /mcp and / through MCP server with auth protection
  if (url.pathname === "/mcp" || url.pathname === "/") {
    const authInstance = createAuth(env, baseURL);
    const expectedAud = `${baseURL}/mcp';'''
if old4 not in content:
    print("FAIL: old4 not found")
    sys.exit(1)
content = content.replace(old4, new4, 1)
applied.append("fix4")

# Fix 5: aud check
old5 = '''          const tokenAud = verified.token?.aud;
          const audValid = Array.isArray(tokenAud)
            ? tokenAud.includes(expectedAud)
            : tokenAud === expectedAud;'''
new5 = "          const tokenAud = verified.token?.aud;\n" \
       "          const audValid = Array.isArray(tokenAud)\n" \
       "            ? tokenAud.includes(expectedAud) || tokenAud.includes(" + chr(96) + "${baseURL}" + chr(96) + ")\n" \
       "            : tokenAud === expectedAud || tokenAud === " + chr(96) + "${baseURL}" + chr(96) + ";"
if old5 not in content:
    print("FAIL: old5 not found")
    sys.exit(1)
content = content.replace(old5, new5, 1)
applied.append("fix5")

with open('src/index.ts', 'w', encoding='utf-8') as f:
    f.write(content)

print("Applied:", applied)
