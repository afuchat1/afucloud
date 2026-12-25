import type { GetStaticPaths, GetStaticProps } from 'next';
import DocsPage from '@/screens/docs';
import { DOCS_SECTIONS, docsSectionIdFromSlug, type DocsSectionId } from '@/lib/docs-routes';

type DocsTopicProps = {
  sectionId: DocsSectionId;
};

// Statically exported: every documentation topic is known at build time.
export const getStaticPaths: GetStaticPaths = async () => ({
  paths: DOCS_SECTIONS.map((section) => ({ params: { slug: section.slug.split('/') } })),
  fallback: false,
});

export const getStaticProps: GetStaticProps<DocsTopicProps> = async ({ params }) => {
  const sectionId = docsSectionIdFromSlug(params?.slug as string[] | undefined);
  if (!sectionId) return { notFound: true };

  return { props: { sectionId } };
};

export default function DocsTopicRoute({ sectionId }: DocsTopicProps) {
  return <DocsPage sectionId={sectionId} />;
}
