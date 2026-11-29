import type { Metadata } from 'next';

import { PaperLanding } from '../_components/paper-landing';

export const metadata: Metadata = {
  title: 'ViewMark | Paper concept validation',
  description:
    'A research-stage ViewMark concept page for validating browser-based 3D file processing, review links, and feedback in scene context.',
};

export default function PaperValidationPage() {
  return <PaperLanding />;
}
