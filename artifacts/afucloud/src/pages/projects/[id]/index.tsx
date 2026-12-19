import type { GetServerSideProps } from 'next';
import ProjectDetailPage from '@/screens/project-detail';
import { ProtectedPage } from '@/components/route-shell';

// Rendered per request: the page reads the project id from the router and the
// signed-in session, which are not available during static prerender.
export const getServerSideProps: GetServerSideProps = async () => ({ props: {} });

export default function ProjectDetailRoute() {
  return <ProtectedPage><ProjectDetailPage /></ProtectedPage>;
}
