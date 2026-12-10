import { useEffect, useMemo, useState } from 'react';
import type { LinkedInPost } from '../../data/linkedin';
interface Props { posts: LinkedInPost[]; name: string; photo: string; headline: string; preview?: boolean }
function Glyph({kind}:{kind:string}) {
 const paths:Record<string,string>={link:'M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2 M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2',external:'M14 3h7v7 M21 3 11 13 M10 3H4v17h17v-6',search:'m21 21-5-5 M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0'};
 return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[kind]}/></svg>;
}
function RichText({text}:{text:string}) {
 return <>{text.split(/(https?:\/\/[^\s]+|#[\p{L}\p{N}_]+)/gu).map((part,i)=>part.startsWith('http')?<a key={i} href={part} target="_blank" rel="noreferrer">{part}</a>:part.startsWith('#')?<a key={i} href={`/linkedin/posts?q=${encodeURIComponent(part)}`}>{part}</a>:part)}</>;
}
function Card({post, name, photo, headline}:{post:LinkedInPost;name:string;photo:string;headline:string}) {
 const [copied,setCopied]=useState(false);
 async function copy(){try{await navigator.clipboard.writeText(`${location.origin}/linkedin/posts#${post.id}`);setCopied(true);window.setTimeout(()=>setCopied(false),2000);}catch{setCopied(false);}}
 return <article className="li-card li-post" id={post.id}>
  <div className="li-post-author"><a href="/linkedin/profile" aria-label={`View ${name}’s profile`}><img className="li-avatar" src={photo} alt=""/></a><div><a className="li-author-name" href="/linkedin/profile">{name} <span className="li-in-badge" aria-label="LinkedIn">in</span></a><p className="li-author-headline">{headline}</p><p className="li-post-date">{post.dateLabel} <span aria-hidden="true">· 🌐</span></p></div></div>
  <div className="li-post-text"><RichText text={post.text}/></div>
  {post.quotedText&&<section className="li-quoted-post" aria-label="Shared post"><p className="li-quote-label">Shared post</p><div className="li-post-text"><RichText text={post.quotedText}/></div></section>}
  {post.images.length>0&&<div className={`li-post-media ${post.images.length>1?'li-gallery':''}`}>{post.images.map((img,i)=><a key={img.src} href={img.src} target="_blank" rel="noreferrer" aria-label={`Open image ${i+1} of ${post.images.length}`}><img src={img.src} alt={img.alt||`Image ${i+1} accompanying ${post.text.split('\n')[0].slice(0,100)}`} loading="lazy"/></a>)}</div>}
  {post.video&&<a className="li-video-link" href={post.sourceUrl} target="_blank" rel="noreferrer">▷ Watch the video on LinkedIn <Glyph kind="external"/></a>}
  {post.links.length>0&&<div className="li-post-links">{post.links.slice(0,2).map(link=><a key={link.url} href={link.url} target="_blank" rel="noreferrer"><Glyph kind="link"/><span>{link.text||new URL(link.url).hostname}</span><Glyph kind="external"/></a>)}</div>}
  <div className="li-post-actions"><button onClick={copy}><Glyph kind="link"/>{copied?'Copied!':'Copy link'}</button><a href={post.sourceUrl} target="_blank" rel="noreferrer"><Glyph kind="external"/>View on LinkedIn</a></div>
 </article>;
}
export default function PostsFeed({posts,name,photo,headline,preview=false}:Props){
 const [query,setQuery]=useState(''),[filter,setFilter]=useState('all'),[sort,setSort]=useState('newest'),[limit,setLimit]=useState(12);
 useEffect(()=>{const params=new URLSearchParams(location.search);setQuery(params.get('q')||'');if(location.hash){const id=decodeURIComponent(location.hash.slice(1)),index=posts.findIndex(p=>p.id===id);if(index>=0){setLimit(index+1);window.setTimeout(()=>document.getElementById(id)?.scrollIntoView(),150);}}},[posts]);
 const filtered=useMemo(()=>{const q=query.toLocaleLowerCase().trim();let result=posts.filter(p=>(!q||`${p.text} ${p.quotedText}`.toLocaleLowerCase().includes(q))&&(filter==='all'||filter==='images'&&p.images.length>0||filter==='text'&&!p.images.length&&!p.video||filter==='video'&&p.video));if(sort==='oldest')result=[...result].reverse();return result;},[posts,query,filter,sort]);
 return <>
 {!preview&&<section className="li-card li-feed-controls"><div className="li-feed-title"><div><div className="li-eyebrow">IDEAS. BUILDS. LITTLE MILESTONES.</div><h1>All posts<span className="li-count-badge">{posts.length}</span></h1></div><span className="li-feed-spark" aria-hidden="true">✳</span></div><p className="li-muted">A running journal of things I’m building, learning, and exploring.</p><label className="li-search-box" htmlFor="post-search"><Glyph kind="search"/><input id="post-search" type="search" placeholder="Search posts, topics, or hashtags" value={query} onChange={e=>{setQuery(e.target.value);setLimit(12);}}/></label><div className="li-filter-tabs" role="group" aria-label="Filter posts">{[['all','All posts'],['images','With images'],['text','Text'],['video','Video']].map(([value,label])=><button key={value} aria-pressed={filter===value} className={filter===value?'selected':''} onClick={()=>{setFilter(value);setLimit(12);}}>{label}</button>)}</div></section>}
 {!preview&&<div className="li-results-bar"><span role="status">{filtered.length} {filtered.length===1?'post':'posts'}{query?` matching “${query}”`:''}</span><label>Sort by: <select aria-label="Sort posts" value={sort} onChange={e=>setSort(e.target.value)}><option value="newest">Newest</option><option value="oldest">Oldest</option></select></label></div>}
 <div className="li-post-list">{filtered.slice(0,preview?2:limit).map(post=><Card key={post.id} {...{post,name,photo,headline}}/>)}</div>
 {filtered.length===0&&<section className="li-card li-empty"><Glyph kind="search"/><h2>No posts found.</h2><p>Try a different topic or clear your filters.</p><button className="li-outline-button" onClick={()=>{setQuery('');setFilter('all');}}>Show all posts</button></section>}
 {!preview&&limit<filtered.length&&<button className="li-load-more" onClick={()=>setLimit(n=>n+12)}>Show more posts <span>({filtered.length-limit} remaining)</span></button>}
 {!preview&&filtered.length>0&&limit>=filtered.length&&<p className="li-end-note">You’re all caught up. More thoughts over on <a href="/blog">the blog ↗</a></p>}
 </>;
}
