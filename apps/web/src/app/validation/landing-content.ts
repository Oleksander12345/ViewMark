export type AudienceCard = {
  title: string;
  body: string;
};

export type PainPoint = {
  title: string;
  body: string;
};

export type WorkflowStep = {
  title: string;
  body: string;
};

export type FeaturePreview = {
  title: string;
  body: string;
  why: string;
  tag: string;
};

export type ComparisonCard = {
  title: string;
  pros?: string[];
  limitations?: string[];
  potentialAdvantages?: string[];
};

export type AdvantageCard = {
  title: string;
  body: string;
  highlight: string;
};

export type SurveyField =
  | {
      id: 'role';
      label: string;
      type: 'select';
      options: string[];
    }
  | {
      id: 'formats' | 'workflow' | 'painPoint';
      label: string;
      type: 'textarea';
      placeholder: string;
    }
  | {
      id: 'interest';
      label: string;
      type: 'rating';
      options: string[];
    }
  | {
      id: 'email';
      label: string;
      type: 'email';
      placeholder: string;
      optional: true;
    };

export const landingContent = {
  wordmark: 'ViewMark',
  stageBadge: 'Concept validation',
  navItems: [
    { href: '#problem', label: 'Problem' },
    { href: '#concept', label: 'Concept' },
    { href: '#advantages', label: 'Advantages' },
    { href: '#survey', label: 'Survey' },
  ],
  hero: {
    headline: '3D projects you can open, review, and discuss in the browser.',
    subheadline:
      'ViewMark explores a workflow where 3D teams can upload models, process them on the server, open them in the browser, share a link with a client, and collect feedback in the context of the scene.',
    primaryCta: 'Take the 3-minute survey',
    secondaryCta: 'View the concept',
  },
  conceptPreview: {
    headline: 'From 3D file to browser review.',
    body: 'ViewMark is validating an approach where a heavy scene is processed on the server, prepared into a viewer-friendly format, and opened by a client through a simple link. Comments in 3D are part of this workflow, not its only value.',
    callouts: [
      '3D file upload',
      'Server-side processing',
      'Browser viewer',
      'Client review link',
      'Feedback in scene context',
      'Adaptable 3D pipelines',
    ],
  },
  audience: [
    {
      title: 'For 3D designers',
      body: 'Prepare a 3D project for browser review and collect clearer feedback without extra screenshots, exports, and file handoffs.',
    },
    {
      title: 'For visualization studios',
      body: 'Share scenes, viewpoints, and revision context with clients in a more structured review workflow.',
    },
    {
      title: 'For clients',
      body: 'Review a prepared scene through a link and leave feedback without installing complex 3D software.',
    },
  ] satisfies AudienceCard[],
  researchFocus: {
    label: 'Research focus',
    value: 'Preparing 3D scenes for browser review',
  },
  painPoints: [
    {
      title: 'Production formats are built for work, not review',
      body: '.max and other production files are useful for designers, but they are not always practical for fast browser-based client review.',
    },
    {
      title: 'Scene preparation takes time',
      body: 'Before a client can review a scene, teams often need to export, optimize, verify, and package the project separately.',
    },
    {
      title: 'Feedback gets detached from the model',
      body: 'When review happens in chats, PDFs, screenshots, or calls, comments, viewpoints, and revision context quickly become scattered.',
    },
  ] satisfies PainPoint[],
  workflow: [
    {
      title: 'Upload a 3D file',
      body: 'A team uploads a scene or prepared 3D file for browser-based review.',
    },
    {
      title: 'Process it on the server',
      body: 'ViewMark is designed to handle conversion and optimization on the server to reduce manual preparation before review.',
    },
    {
      title: 'Open it in the browser',
      body: 'The prepared scene becomes available in a viewer-friendly format without requiring complex 3D tools on the client side.',
    },
    {
      title: 'Share a review link',
      body: 'The client receives a focused link to the scene, viewpoint, or review context.',
    },
    {
      title: 'Collect feedback in context',
      body: 'Comments, viewpoints, and review history stay closer to the model they refer to.',
    },
  ] satisfies WorkflowStep[],
  features: [
    {
      title: 'Broader 3D format workflow',
      body: 'ViewMark is oriented around workflows that can move beyond polished web exports and closer to production-oriented files.',
      why: 'Fewer breaks between the working scene and the client review experience.',
      tag: 'Formats',
    },
    {
      title: '.max in the review pipeline',
      body: 'The concept explores how .max scenes can become part of the preparation flow for browser-based review.',
      why: '.max is often a real working format for 3D visualization, but not a convenient format for client review.',
      tag: '.max',
    },
    {
      title: 'Server-side processing',
      body: 'Heavy conversion and optimization are intended to happen on the server instead of manually on every local device.',
      why: 'This could reduce manual preparation and make scene handoff to clients simpler.',
      tag: 'Processing',
    },
    {
      title: 'Browser-based viewing',
      body: 'A prepared scene can be opened in a browser viewer without installing complex 3D software.',
      why: 'Clients can review the result and respond with less setup friction.',
      tag: 'Browser viewer',
    },
    {
      title: 'Feedback in scene context',
      body: 'Feedback can be tied to objects, zones, viewpoints, or specific places in 3D space.',
      why: 'The team can better understand what each note refers to.',
      tag: 'Context',
    },
    {
      title: 'Adaptable 3D pipelines',
      body: 'ViewMark should be flexible around the tools, formats, and processes used by 3D designers and studios.',
      why: 'Teams should not need to rebuild the entire workflow around one rigid tool.',
      tag: 'Flexibility',
    },
  ] satisfies FeaturePreview[],
  advantagesIntro: {
    headline: 'Why this workflow could be useful for 3D teams.',
    body: 'ViewMark is researching a tool for preparing, reviewing, and discussing 3D projects in the browser, with attention to production files, server-side processing, browser viewing, and feedback in scene context.',
  },
  advantages: [
    {
      title: 'More formats, fewer workflow breaks',
      body: 'Many review tools work best after a scene has already been prepared as a web export. ViewMark is oriented around a broader set of 3D formats and studio workflows closer to real production work.',
      highlight: 'Oriented around .max / GLB / GLTF / OBJ-style workflows',
    },
    {
      title: '.max scenes can enter the review pipeline',
      body: 'Instead of manually preparing every scene for presentation, ViewMark explores how heavy source scenes, including .max projects, can move closer to client-friendly browser review.',
      highlight: 'Production scene -> browser review',
    },
    {
      title: 'Processing happens on the server',
      body: 'Large 3D scenes often need conversion and optimization. ViewMark is designed to perform these steps on the server, so review does not depend only on manual exports or the client device.',
      highlight: 'Less manual preparation before scene handoff',
    },
    {
      title: 'Adaptable to different 3D pipelines',
      body: 'Teams use different authoring tools, formats, and export processes. The ViewMark concept should not be locked to one tool and is being validated around flexible integration paths.',
      highlight: 'Flexible conversion and review workflow',
    },
  ] satisfies AdvantageCard[],
  comparisonIntro: 'How ViewMark differs from common review workflows.',
  comparisons: [
    {
      title: 'Chat + screenshots',
      pros: ['Fast and familiar'],
      limitations: [
        'Feedback gets detached from the model',
        'Camera angle and context are often lost',
        'Revision history becomes scattered',
      ],
    },
    {
      title: 'PDF / static markups',
      pros: ['Useful for simple visual notes'],
      limitations: [
        'No interactive 3D context',
        'Comments need to be mapped back into the scene manually',
        'The document becomes outdated after design changes',
      ],
    },
    {
      title: 'Generic 3D viewers',
      pros: ['Useful for showing the model'],
      limitations: [
        'Often require manual file preparation',
        'May not support production source formats like .max',
        'Feedback and revision history may still happen outside the viewer',
      ],
    },
    {
      title: 'ViewMark concept',
      potentialAdvantages: [
        'More attention to real 3D files and production workflows',
        '.max scenes can enter the review pipeline',
        'Server-side conversion and optimization',
        'Browser-based review for clients',
        'Comments and viewpoints in scene context',
        'Flexibility around different 3D tools and pipelines',
      ],
    },
  ] satisfies ComparisonCard[],
  surveyMotivation:
    'Your answers help us understand whether 3D teams need a tool that combines file processing, browser viewing, client sharing, and feedback in the context of the scene.',
  surveyReasons: [
    'Takes around 3 minutes',
    'No signup or payment required',
    'Helps decide what to build first',
  ],
  transparencyNote:
    'ViewMark is currently a concept under validation. We are testing whether 3D teams need a workflow that combines file upload, server-side processing, browser viewing, and feedback in scene context.',
  footerNote:
    'Concept validation for preparing, reviewing, and discussing 3D projects in the browser.',
};

export const surveyFields: SurveyField[] = [
  {
    id: 'role',
    label: 'Which role are you closest to?',
    type: 'select',
    options: [
      '3D designer',
      'Interior designer',
      'Architect',
      '3D visualization studio',
      'Project/client stakeholder',
      'Other',
    ],
  },
  {
    id: 'formats',
    label: 'Which 3D formats or programs do you work with most often?',
    type: 'textarea',
    placeholder: 'For example: .max, Blender, SketchUp, Revit, GLB/GLTF, OBJ, FBX...',
  },
  {
    id: 'workflow',
    label: 'How do you currently prepare 3D projects for client review?',
    type: 'textarea',
    placeholder: 'Exports, screenshots, video, PDF, viewer links, calls, manual optimization...',
  },
  {
    id: 'painPoint',
    label: 'What creates the most friction in this process?',
    type: 'textarea',
    placeholder: 'Formats, heavy files, export steps, manual preparation, feedback, revisions...',
  },
  {
    id: 'interest',
    label:
      'How useful would a workflow be where a 3D file is uploaded, processed on the server, opened in the browser, and reviewed in scene context?',
    type: 'rating',
    options: ['1', '2', '3', '4', '5'],
  },
  {
    id: 'email',
    label: 'Email, if you would like to see an early prototype or join a short interview.',
    type: 'email',
    placeholder: 'name@studio.com',
    optional: true,
  },
];
