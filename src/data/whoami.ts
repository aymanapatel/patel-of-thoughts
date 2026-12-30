export interface WhoamiLine {
  tag: 'info' | 'status';
  text: string;
}

export const whoamiLines: WhoamiLine[] = [
  {
    tag: 'info',
    text: 'Ayman Patel. Full-stack and AI engineer based in London.',
  },
  {
    tag: 'info',
    text: '(2025-2026) MSc Advanced Computer Science, Queen Mary University of London.',
  },
  {
    tag: 'info',
    text: '(2019–2025) 6 years at Mastercard, from Software Engineer I to Senior Software Engineer, owning all layers of stack from design, architecture to coding and prod support.',
  },
  {
    tag: 'info',
    text: 'Java / Spring and React / TypeScript, plus LLM and agentic systems (Nebius AI Fellowship). I run multiple coding agents to plan, build and review my work every day.',
  },

  {
    tag: 'info',
    text: 'Hackathon regular in the London scene. My AI research agent won Most Secure Build at {Tech: Europe}, and I placed 3rd at Encode.',
  },
  {
    tag: 'info',
    text: 'Mentored interns, active in the engineering guilds, write my own blog on all layers of the stack!',
  },
  { tag: 'status', text: 'Open to Senior and SWE II roles. Available now.' },
];
