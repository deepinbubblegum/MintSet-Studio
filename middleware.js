import { NextResponse } from 'next/server';

// Everything else needs a session. Add nothing here that could show one project's data to another
const PUBLIC_API = ['/api/auth/login', '/api/auth/setup'];
const PUBLIC_FILES = /^\/(_next\/static|imgs)\/|^\/favicon\.ico$/;
const AUTH_CHECK = '/api/internal/auth-check';

const refuse = (status, error) => NextResponse.json({ error }, { status });

/** Asks the app, because middleware cannot reach the database. Throws unless it gets an answer. */
async function askStatus(request, path) {
  // In the body, so that nothing the caller sends mixes with the secret in the headers
  const { headers } = request;
  const task = headers.has('x-internal-task')
    ? { id: headers.get('x-internal-task'), secret: headers.get('x-internal-secret') }
    : undefined;
  // Never the address the caller used: this request carries the secret
  const response = await fetch(`http://127.0.0.1:${process.env.PORT}${AUTH_CHECK}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-internal-secret': process.env.INTERNAL_AUTH_SECRET,
      cookie: request.headers.get('cookie') ?? ''
    },
    body: JSON.stringify({ path, task }),
    cache: 'no-store',
    redirect: 'manual'
  });
  if (!response.ok) throw new Error(`The access check answered ${response.status}`);
  return (await response.json()).status;
}

/**
 * First of two access checks, for every request: there must be no `config.matcher`. Next answers only
 * /_next/image before this, so next.config.js turns that off.
 * The second check is withAuth in each API route.
 * @param {import('next/server').NextRequest} request
 */
export default async function middleware(request) {
  if (!process.env.INTERNAL_AUTH_SECRET) {
    console.error('INTERNAL_AUTH_SECRET is missing, so every request is refused. Start the app with "npm start".');
    return refuse(503, 'The app was not started correctly');
  }

  const { pathname, search } = request.nextUrl;
  // The route checks the secret itself; asking it about itself would never end
  if (pathname === AUTH_CHECK && request.method === 'POST') return NextResponse.next();

  // The app has no server actions
  if (request.headers.has('next-action')) return refuse(403, 'Not allowed');

  let path;
  try {
    path = decodeURIComponent(pathname);
  } catch {
    return refuse(404, 'Not found');
  }
  // Any other method or spelling would answer 405 and show that the route exists
  if (path === AUTH_CHECK) return refuse(404, 'Not found');
  const isApi = /^\/api(\/|$)/.test(path);
  if (isApi && ['cross-site', 'same-site'].includes(request.headers.get('sec-fetch-site')))
    return refuse(403, 'Not allowed');

  if (PUBLIC_API.includes(pathname)) return NextResponse.next();
  if (PUBLIC_FILES.test(pathname) && !/(^|\/)\.\.(\/|$)|\\/.test(path)) return NextResponse.next();

  let status;
  try {
    status = await askStatus(request, pathname);
  } catch (error) {
    console.error('Access check failed:', String(error));
    return refuse(503, 'Could not check access');
  }

  // Next turns the address into a path, so people who came by another host name stay on it
  const goTo = target => NextResponse.redirect(new URL(target, request.url));
  if (!isApi && status === 'setup') return pathname === '/setup' ? NextResponse.next() : goTo('/setup');
  if (pathname === '/setup') return goTo('/');
  if (pathname === '/login') return NextResponse.next();

  switch (status) {
    case 'ok':
      return NextResponse.next();
    case 'login':
    case 'setup':
      return isApi ? refuse(401, 'Not logged in') : goTo(`/login?redirect=${encodeURIComponent(pathname + search)}`);
    case 'forbidden':
      // No route has this path, so Next shows its "not found" page
      return isApi ? refuse(404, 'Not found') : NextResponse.rewrite(new URL('/404', request.url), { status: 404 });
    case 'stopped':
      return refuse(409, 'The task has ended');
    default:
      return refuse(503, 'Could not check access');
  }
}
