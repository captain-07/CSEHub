/**
 * `/robots.txt`, served as a Vercel Function (see the rewrite in `vercel.json`).
 *
 * It is not a static file because the `Sitemap:` directive must be an absolute
 * URL, and the site is served from more than one host (production, preview
 * deployments, localhost). Built from the request, it is right on all of them.
 *
 * The disallowed paths are the ones that carry no content and would waste a
 * crawl: the editor, the account page, sign-in, and the API — whose JSON is for
 * the frontend, not for an index.
 */

function originOf(req) {
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'localhost';
  const proto = req.headers['x-forwarded-proto'] || 'https';
  return `${proto}://${host}`;
}

module.exports = (req, res) => {
  const body = `# robots.txt for CSEHub
User-agent: *
Allow: /

# No editorial value, and /admin is signed-in content.
Disallow: /admin
Disallow: /profile
Disallow: /login
Disallow: /api/

Sitemap: ${originOf(req)}/sitemap.xml
`;

  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=3600, stale-while-revalidate=86400');
  res.status(200).send(body);
};
