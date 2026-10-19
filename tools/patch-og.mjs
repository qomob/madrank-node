// dev-only:给 OG 路由加 限流 + 缓存头(一次性补丁)。
import { readFileSync, writeFileSync } from 'node:fs'
const p = 'app/api/og/usage/route.tsx'
let s = readFileSync(p, 'utf8')

const imp = "import { checkRateLimit, clientIp } from '@/lib/ratelimit';"
if (!s.includes(imp)) {
  s = s.replace("import { siteUrl } from '@/lib/env';", "import { siteUrl } from '@/lib/env';\n" + imp)
  writeFileSync(p, s)
  console.log('imports ok')
} else { console.log('imports already present') }

const gate = [
  "  // 防滥用:宽松 IP 限流(fail-open + 600/h;图片端点是只读公共面,社交抓取不会撞线)",
  '  const ogIp = clientIp(req);',
  '  const ogLimit = await checkRateLimit({',
  "    key: 'og:' + ogIp,",
  '    limit: 600,',
  '    windowSeconds: 3600,',
  "    onDbError: 'open',",
  '  });',
  '  if (!ogLimit.allowed) {',
  "    return NextResponse.json({ error: 'RATE_LIMITED' }, { status: 429 });",
  '  }',
  '',
  '  const img = new ImageResponse(',
].join('\n')
if (!s.includes('const img = new ImageResponse')) {
  s = s.replace('  return new ImageResponse(', gate)
  console.log('gate ok')
} else { console.log('gate already present') }

const wrap = [
  '    { width: 1200, height: 630 },',
  '  );',
  '',
  '  return new Response(img.body, {',
  '    status: img.status,',
  '    headers: {',
  '      ...Object.fromEntries(img.headers.entries()),',
  "      'Cache-Control': 'public, s-maxage=300, max-age=60',",
  '    },',
  '  });',
].join('\n')
if (!s.includes("'Cache-Control': 'public, s-maxage=300, max-age=60'")) {
  s = s.replace('    { width: 1200, height: 630 },\n  );', wrap)
  writeFileSync(p, s)
  console.log('wrap ok')
} else { console.log('wrap already present') }
