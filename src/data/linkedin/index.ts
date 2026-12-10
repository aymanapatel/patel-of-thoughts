export interface LinkedInPost {
  id: string;
  text: string;
  quotedText: string;
  dateLabel: string;
  sourceUrl: string;
  images: { src: string; alt: string }[];
  links: { url: string; text: string }[];
  video: boolean;
}
