import ProjectWebhooksPage from '@/screens/project-webhooks';
import { ProtectedPage } from '@/components/route-shell';

// The project id is a query parameter (`/projects/detail/webhooks?id=…`)
// because the app is statically exported.
export default function ProjectWebhooksRoute() {
  return <ProtectedPage><ProjectWebhooksPage /></ProtectedPage>;
}
