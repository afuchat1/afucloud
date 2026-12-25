import ProjectAnalyticsPage from '@/screens/project-analytics';
import { ProtectedPage } from '@/components/route-shell';

// The project id is a query parameter (`/projects/detail/analytics?id=…`)
// because the app is statically exported.
export default function ProjectAnalyticsRoute() {
  return <ProtectedPage><ProjectAnalyticsPage /></ProtectedPage>;
}
