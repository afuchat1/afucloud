import type { GetServerSideProps } from 'next';
import ProjectWebhooksPage from '@/screens/project-webhooks';
import { ProtectedPage } from '@/components/route-shell';

// Rendered per request: the page reads the project id from the router and the
// signed-in session, which are not available during static prerender.
export const getServerSideProps: GetServerSideProps = async () => ({ props: {} });

export default function ProjectWebhooksRoute() {
  return <ProtectedPage><ProjectWebhooksPage /></ProtectedPage>;
}
