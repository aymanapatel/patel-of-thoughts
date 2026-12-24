import { useEffect, useMemo, useState } from 'react';
import type { LinkedInPost as FeedPost } from '../../data/linkedin';

interface Props {
  posts: FeedPost[];
}
function Glyph({ kind }: { kind: 'link' | 'external' | 'search' }) {
  const paths = {
    link: 'M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2 M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2',
    external: 'M14 3h7v7 M21 3 11 13 M10 3H4v17h17v-6',
    search: 'm21 21-5-5 M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0',
  };
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[kind]} />
    </svg>
  );
}
function RichText({ text }: { text: string }) {
  return (
    <>
      {text.split(/(https?:\/\/[^\s]+|#[\p{L}\p{N}_]+)/gu).map((part, i) =>
        part.startsWith('http') ? (
          <a key={i} href={part} target="_blank" rel="noreferrer">
            {part}
          </a>
        ) : part.startsWith('#') ? (
          <a
            key={i}
            className="entry-hashtag"
            href={`/feed?q=${encodeURIComponent(part)}`}
          >
            {part}
          </a>
        ) : (
          part
        ),
      )}
    </>
  );
}
function splitPost(text: string) {
  const lines = text.split('\n');
  const index = lines.findIndex((line) => /[\p{L}\p{N}]/u.test(line));
  if (index < 0 || lines[index].length > 200) return { title: '', body: text };
  return {
    title: lines
      .slice(0, index + 1)
      .filter(Boolean)
      .join(' '),
    body: lines
      .slice(index + 1)
      .join('\n')
      .trim(),
  };
}
function Entry({ post, number }: { post: FeedPost; number: number }) {
  const [copyStatus, setCopyStatus] = useState('Copy permalink');
  const { title, body } = splitPost(post.text);
  const kind = post.video
    ? 'VIDEO'
    : post.images.length
      ? 'PHOTO NOTE'
      : post.links.length || /https?:\/\//.test(post.text)
        ? 'LINK NOTE'
        : 'NOTE';
  async function copy() {
    try {
      await navigator.clipboard.writeText(`${location.origin}/feed#${post.id}`);
      setCopyStatus('Link copied');
    } catch {
      setCopyStatus('Copy unavailable');
    }
    window.setTimeout(() => setCopyStatus('Copy permalink'), 2000);
  }
  return (
    <article className="feed-entry" id={post.id} aria-label={`Entry ${number}`}>
      <header className="entry-meta">
        <a href={`#${post.id}`} className="entry-number">
          {String(number).padStart(3, '0')}
        </a>
        <span className="entry-kind">{kind}</span>
        <span className="entry-date">{post.dateLabel}</span>
      </header>
      {title && (
        <h2 className="entry-title">
          <RichText text={title} />
        </h2>
      )}
      {body && (
        <div className="entry-text">
          <RichText text={body} />
        </div>
      )}
      {post.quotedText && (
        <section className="entry-quote" aria-label="Quoted post">
          <p className="entry-label">QUOTED POST</p>
          <div className="entry-text">
            <RichText text={post.quotedText} />
          </div>
        </section>
      )}
      {post.images.length > 0 && (
        <div
          className={`entry-media ${post.images.length > 1 ? 'entry-gallery' : ''}`}
        >
          {post.images.map((img, i) => (
            <a
              key={img.src}
              href={img.src}
              target="_blank"
              rel="noreferrer"
              aria-label={`Open image ${i + 1} of ${post.images.length}`}
            >
              <img
                src={img.src}
                alt={
                  img.alt ||
                  `Image ${i + 1} accompanying ${post.text
                    .split('\n')
                    .find((line) => line.trim())
                    ?.slice(0, 100)}`
                }
                loading="lazy"
              />
            </a>
          ))}
        </div>
      )}
      {post.video && (
        <a
          className="entry-video"
          href={post.sourceUrl}
          target="_blank"
          rel="noreferrer"
        >
          ▷ Watch the original video <Glyph kind="external" />
        </a>
      )}
      {post.links.length > 0 && (
        <section className="entry-links" aria-label="Referenced links">
          <p className="entry-label">
            FOLLOW THE LINKS <span>↗</span>
          </p>
          {post.links.map((link) => (
            <a key={link.url} href={link.url} target="_blank" rel="noreferrer">
              <span className="entry-link-icon">
                <Glyph kind="link" />
              </span>
              <span>
                <strong>
                  {new URL(link.url).hostname.replace(/^www\./, '')}
                </strong>
                <small>{link.url}</small>
              </span>
              <Glyph kind="external" />
            </a>
          ))}
        </section>
      )}
      <footer className="entry-actions">
        <button onClick={copy}>
          <Glyph kind="link" />
          <span role="status">{copyStatus}</span>
        </button>
        <a href={post.sourceUrl} target="_blank" rel="noreferrer">
          Original on LinkedIn <Glyph kind="external" />
        </a>
      </footer>
    </article>
  );
}
export default function PostsFeed({ posts }: Props) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [sort, setSort] = useState('newest');
  const [limit, setLimit] = useState(12);
  const [showAll, setShowAll] = useState(false);
  useEffect(() => {
    setQuery(new URLSearchParams(location.search).get('q') || '');
    let scrollTimer: number | undefined;
    const handleHashChange = () => {
      window.clearTimeout(scrollTimer);
      let id: string;
      try {
        id = decodeURIComponent(location.hash.slice(1));
      } catch {
        setShowAll(false);
        return;
      }
      setShowAll(id === 'all');
      if (id === 'all') return;
      const index = posts.findIndex((post) => post.id === id);
      if (index >= 0) {
        setLimit((current) => Math.max(current, index + 1));
        scrollTimer = window.setTimeout(
          () => document.getElementById(id)?.scrollIntoView(),
          150,
        );
      }
    };
    handleHashChange();
    window.addEventListener('hashchange', handleHashChange);
    return () => {
      window.removeEventListener('hashchange', handleHashChange);
      window.clearTimeout(scrollTimer);
    };
  }, [posts]);
  const filtered = useMemo(() => {
    const q = query.toLocaleLowerCase().trim();
    const result = posts.filter(
      (post) =>
        (!q ||
          `${post.text} ${post.quotedText}`.toLocaleLowerCase().includes(q)) &&
        (filter === 'all' ||
          (filter === 'links' &&
            (post.links.length > 0 || /https?:\/\//.test(post.text))) ||
          (filter === 'images' && post.images.length > 0) ||
          (filter === 'text' && !post.images.length && !post.video) ||
          (filter === 'video' && post.video)),
    );
    return sort === 'oldest' ? [...result].reverse() : result;
  }, [posts, query, filter, sort]);
  return (
    <>
      <section className="feed-intro">
        <div className="feed-eyebrow">
          <span /> $ tail -f ./feed
        </div>
        <h1>
          Posts, links,
          <br />& passing thoughts<span>.</span>
        </h1>
        <p>
          A running notebook of things I’m building, reading, and figuring out.
          Small updates from a life in software.
        </p>
        <div className="feed-intro-bottom">
          <span>{posts.length} entries in the notebook</span>
          <a href="/feed/rss.xml">Read in your RSS reader ↗</a>
        </div>
      </section>
      <section className="feed-tools" aria-label="Search and filter entries">
        <label className="feed-search" htmlFor="post-search">
          <Glyph kind="search" />
          <input
            id="post-search"
            type="search"
            placeholder="Find a thought, a topic, a link…"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setLimit(12);
            }}
          />
        </label>
        <div className="feed-filter-row">
          <div
            className="feed-filters"
            role="group"
            aria-label="Filter entries"
          >
            {[
              ['all', 'All entries'],
              ['links', 'Links'],
              ['images', 'Photos'],
              ['text', 'Text'],
              ['video', 'Video'],
            ].map(([value, label]) => (
              <button
                key={value}
                aria-pressed={filter === value}
                className={filter === value ? 'selected' : ''}
                onClick={() => {
                  setFilter(value);
                  setLimit(12);
                }}
              >
                {label}
              </button>
            ))}
          </div>
          <label className="feed-sort">
            <span className="sr-only">Sort entries</span>
            <select
              aria-label="Sort entries"
              value={sort}
              onChange={(event) => setSort(event.target.value)}
            >
              <option value="newest">Newest first</option>
              <option value="oldest">Oldest first</option>
            </select>
          </label>
        </div>
      </section>
      <div className="feed-results" role="status">
        {filtered.length} {filtered.length === 1 ? 'entry' : 'entries'}
        {query ? ` matching “${query}”` : ''}
        <span>full posts · no algorithm</span>
      </div>
      <div className="feed-entries">
        {filtered.slice(0, showAll ? filtered.length : limit).map((post) => (
          <Entry
            key={post.id}
            post={post}
            number={posts.length - posts.indexOf(post)}
          />
        ))}
      </div>
      {filtered.length === 0 && (
        <section className="feed-empty">
          <h2>Nothing on this page of the notebook.</h2>
          <p>Try another topic, or start again with all entries.</p>
          <button
            className="feed-button"
            onClick={() => {
              setQuery('');
              setFilter('all');
            }}
          >
            Show all entries
          </button>
        </section>
      )}
      {!showAll && limit < filtered.length && (
        <button
          className="feed-load-more"
          onClick={() => setLimit((value) => value + 12)}
        >
          A few more entries{' '}
          <span>{filtered.length - limit} left to explore ↓</span>
        </button>
      )}
      {filtered.length > 0 && (showAll || limit >= filtered.length) && (
        <p className="feed-end">
          That’s the notebook for now.{' '}
          <a href="/feed/rss.xml">Keep in touch via RSS ↗</a>
        </p>
      )}
    </>
  );
}
