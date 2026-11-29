import type { Metadata } from 'next';

import { BentoLanding } from '../_components/bento-landing';

export const metadata: Metadata = {
  title: 'ViewMark | Browser-based 3D workflow validation',
  description:
    'A ViewMark validation page for a workflow that combines 3D files, server-side processing, browser viewing, client sharing, and feedback in scene context.',
};

export default function BentoValidationPage() {
  return <BentoLanding />;
}
