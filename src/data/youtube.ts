import { profile } from './profile';

export interface Video {
  id: string;
  title: string;
  date: Date;
}

export const channel = {
  id: 'UCBlsg-UgPlWfPQ6_PSu74Ug',
  name: 'Feed for Thought',
  handle: '@software.engineer.musings',
  tagline:
    'Video explainers on databases, AI, architecture and the history of software.',
  avatar: '/images/youtube-channel.jpg',
  url: profile.links.youtube,
  subscribeUrl: `${profile.links.youtube}?sub_confirmation=1`,
};

// Shown only when the YouTube feed can't be read at build time.
const fallbackVideos: Video[] = [
  {
    id: 'OsBDsu9NVJI',
    title:
      'The Evolution of Programming Languages: 1948 to 2026 from Machine Code to AI Agents',
    date: new Date('2027-01-01T11:23:18Z'),
  },
  {
    id: 'HTGbvxCvf1A',
    title: 'How Vector Databases Actually Work | The Nearest Thing',
    date: new Date('2026-12-31T20:07:51Z'),
  },
  {
    id: 'ZNAYGuAcoLg',
    title: "AI Evals - A Beginner's Guide to Testing LLMs",
    date: new Date('2026-12-31T06:00:24Z'),
  },
];

const decode = (text: string) =>
  text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&');

/** Full-length videos from a YouTube channel feed, newest first. Skips Shorts. */
export function parseFeed(xml: string): Video[] {
  return xml
    .split('<entry>')
    .slice(1)
    .filter((entry) => !entry.includes('youtube.com/shorts/'))
    .flatMap((entry) => {
      const id = entry.match(/<yt:videoId>([\w-]+)</)?.[1];
      const title = entry.match(/<title>([^<]+)</)?.[1];
      const date = new Date(entry.match(/<published>([^<]+)</)?.[1] ?? '');
      return id && title && !Number.isNaN(date.valueOf())
        ? [{ id, title: decode(title).trim(), date }]
        : [];
    })
    .sort((a, b) => b.date.valueOf() - a.date.valueOf());
}

async function fetchVideos(): Promise<Video[]> {
  try {
    const response = await fetch(
      `https://www.youtube.com/feeds/videos.xml?channel_id=${channel.id}`,
      { signal: AbortSignal.timeout(5000) },
    );
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const videos = parseFeed(await response.text());
    if (videos.length === 0) throw new Error('no videos in feed');
    return videos;
  } catch (error) {
    console.warn('[youtube] Using the saved video list:', error);
    return fallbackVideos;
  }
}

let cached: Promise<Video[]> | undefined;

export async function getLatestVideos(count: number): Promise<Video[]> {
  cached ??= fetchVideos();
  return (await cached).slice(0, count);
}
