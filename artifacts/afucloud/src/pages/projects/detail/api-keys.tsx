import ProjectApiKeysPage from '@/screens/project-api-keys';
import { ProtectedPage } from '@/components/route-shell';

// The project id is a query parameter (`/projects/detail/api-keys?id=…`)
// because the app is statically exported.
export default function ProjectApiKeysRoute() {
  return <ProtectedPage><ProjectApiKeysPage /></ProtectedPage>;
}
