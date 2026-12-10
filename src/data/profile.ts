interface ProfileLinks {
  github: string;
  linkedin: string;
  youtube: string;
  twitter: string;
  blog: string;
  cv: string;
}

interface Profile {
  name: string;
  role: string;
  tagline: string;
  links: ProfileLinks;
  education: { institution: string; degree: string; status: string }[];
  experience: {
    company: string;
    title: string;
    start: string;
    end: string;
    description: string;
  }[];
  timeline: {
    type: 'education' | 'work';
    org: string;
    title: string;
    start: string;
    end: string;
    description: string;
    href?: string;
  }[];
}

export const profile: Profile = {
  name: 'Ayman Patel',
  role: 'My name is Ayman Patel. Currently pursuing masters in QMUL and worked as senior software engineer for 6 years at Mastercard',
  tagline:
    'I build resilient systems, thoughtful developer experiences, and products that scale from prototype to production.',
  links: {
    github: 'https://github.com/aymanapatel',
    linkedin: 'https://www.linkedin.com/in/aymanapatel',
    youtube: 'https://www.youtube.com/@patelofthought',
    twitter: 'https://www.x.com/ayman_alderson',
    blog: '/blog',
    cv: '/ayman-cv.pdf',
  },
  education: [
    {
      institution: 'Queen Mary University of London (QMUL)',
      degree: 'Masters in Advanced Computer Science',
      status: 'Currently pursuing',
    },
    {
      institution: 'SVNIT, Surat',
      degree: 'Bachelors in Computer Engineering',
      status: 'Graduated in 2019',
    },
  ],
  experience: [
    {
      company: 'Mastercard',
      title: 'Senior Software Engineer',
      start: '2019',
      end: '2025',
      description:
        'Led delivery of backend services and developer platforms with a focus on reliability, observability, and secure integration.',
    },
    {
      company: 'Mastercard',
      title: 'Intern',
      start: '2018',
      end: '2018',
      description:
        'Rotated across engineering teams, shipping internal tools and learning enterprise-scale systems.',
    },
  ],
  timeline: [
    {
      type: 'education' as const,
      org: 'Queen Mary University of London (QMUL)',
      title: 'Masters in Advanced Computer Science',
      start: '2025',
      end: 'Present',
      description:
        'Pursuing an advanced degree focused on distributed systems, AI, and modern software architecture.',
      href: '/me/qmul-masters',
    },
    {
      type: 'work' as const,
      org: 'Mastercard',
      title: 'Senior Software Engineer',
      start: '2019',
      end: '2025',
      description:
        'Led delivery of backend services and developer platforms with a focus on reliability, observability, and secure integration.',
    },
    {
      type: 'work' as const,
      org: 'Mastercard',
      title: 'Intern',
      start: '2018',
      end: '2018',
      description:
        'Rotated across engineering teams, shipping internal tools and learning enterprise-scale systems.',
    },
    {
      type: 'education' as const,
      org: 'SVNIT, Surat',
      title: 'Bachelors in Computer Engineering',
      start: '2015',
      end: '2019',
      description:
        'Graduated with a degree in Computer Engineering, building a strong foundation in systems, algorithms, and software design.',
    },
  ],
};
