import rss from '@astrojs/rss';
import posts from '../../data/linkedin/posts.json';
const escape = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (character) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        character
      ]!,
  );
export function GET() {
  const site = import.meta.env.PUBLIC_SITE_URL || 'https://patelofthought.com';
  return rss({
    title: 'Patel of Thought — Posts & links',
    description:
      'Ayman Patel’s notebook in public. Things built, useful links, and lessons learned.',
    site,
    items: posts.map((post) => {
      const firstLine =
        post.text.split('\n').find((line) => /[\p{L}\p{N}]/u.test(line)) ||
        'A note from Ayman';
      const content =
        `<p>${escape(post.text).replace(/\n/g, '<br />')}</p>` +
        (post.quotedText
          ? `<blockquote>${escape(post.quotedText).replace(/\n/g, '<br />')}</blockquote>`
          : '') +
        post.images
          .map(
            (image) =>
              `<p><img src="${escape(new URL(image.src, site).href)}" alt="${escape(image.alt || 'Post image')}" /></p>`,
          )
          .join('') +
        post.links
          .map(
            (link) =>
              `<p><a href="${escape(link.url)}">${escape(link.url)}</a></p>`,
          )
          .join('');
      // RSS dates are optional. Keep relative capture dates out of pubDate.
      const exactDate = /^[A-Z][a-z]+ \d{1,2}, \d{4}$/.test(post.dateLabel)
        ? new Date(`${post.dateLabel} 12:00:00 GMT`)
        : undefined;
      return {
        title:
          firstLine.length > 140 ? firstLine.slice(0, 137) + '…' : firstLine,
        description: post.text,
        content,
        link: `/feed#${post.id}`,
        ...(exactDate && !Number.isNaN(exactDate.valueOf())
          ? { pubDate: exactDate }
          : {}),
      };
    }),
    customData: '<language>en-gb</language>',
  });
}
