import posts from '../../data/linkedin/posts.json';
export function GET() {
  return new Response(JSON.stringify(posts), {
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}
