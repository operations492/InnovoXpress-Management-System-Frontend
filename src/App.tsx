import { Navigate, Route, Routes } from 'react-router-dom';
import { ConsoleLayout } from '@/layouts/ConsoleLayout';
import { AdminOnlyRoute } from '@/app/AdminOnlyRoute';
import { DashboardPage } from '@/features/dashboard/DashboardPage';
import { TasksPage } from '@/features/tasks/TasksPage';
import { UsersPage } from '@/features/users/UsersPage';
import { ClientsPage } from '@/features/clients/ClientsPage';
import { DriversPage } from '@/features/drivers/DriversPage';
import { ShiftsPage } from '@/features/shifts/ShiftsPage';
import { ChatPage } from '@/features/chat/ChatPage';
import { MapPage } from '@/features/map/MapPage';
import { ProfilePage } from '@/features/profile/ProfilePage';
import { AdditionalServicesPage } from '@/features/finance/AdditionalServicesPage';
import { FreightItemsPage } from '@/features/finance/FreightItemsPage';
import { ServiceLevelsPage } from '@/features/finance/ServiceLevelsPage';
import { ServiceZonesPage } from '@/features/finance/ServiceZonesPage';
import { ZoneBookEditorPage } from '@/features/finance/ZoneBookEditorPage';
import { ZoneMapPage } from '@/features/finance/ZoneMapPage';
import { InvoicesPage } from '@/features/finance/InvoicesPage';
import { InvoiceDetailPage } from '@/features/finance/InvoiceDetailPage';
import { QuotesPage } from '@/features/finance/QuotesPage';
import { RateCardsPage } from '@/features/finance/RateCardsPage';
import { RateCardEditorPage } from '@/features/finance/RateCardEditorPage';
import { RateCardTestPage } from '@/features/finance/RateCardTestPage';

export default function App() {
  return (
    <Routes>
      <Route element={<ConsoleLayout />}>
        <Route path="/dashboard" element={<DashboardPage />} />
        <Route path="/tasks" element={<TasksPage />} />
        <Route path="/drivers" element={<DriversPage />} />
        <Route path="/shifts" element={<ShiftsPage />} />
        <Route path="/chat" element={<ChatPage />} />
        <Route path="/map" element={<MapPage />} />
        <Route path="/profile" element={<ProfilePage />} />
        {/* Old bookmark: Clients moved under Finance. */}
        <Route path="/clients" element={<Navigate to="/finance/clients" replace />} />
        {/* Finance (Clients included) and Users are admin-only; the backend enforces it. */}
        <Route element={<AdminOnlyRoute />}>
          <Route path="/users" element={<UsersPage />} />
          <Route path="/finance/clients" element={<ClientsPage />} />
          <Route path="/finance/additional-services" element={<AdditionalServicesPage />} />
          <Route path="/finance/freight-items" element={<FreightItemsPage />} />
          <Route path="/finance/service-levels" element={<ServiceLevelsPage />} />
          <Route path="/finance/service-zones" element={<ServiceZonesPage />} />
          <Route path="/finance/service-zones/:bookId" element={<ZoneBookEditorPage />} />
          <Route path="/finance/service-zones/:bookId/map" element={<ZoneMapPage />} />
          <Route path="/finance/invoices" element={<InvoicesPage />} />
          <Route path="/finance/invoices/:invoiceId" element={<InvoiceDetailPage />} />
          <Route path="/finance/quotes" element={<QuotesPage />} />
          <Route path="/finance/rate-cards" element={<RateCardsPage />} />
          <Route path="/finance/rate-cards/:cardId" element={<RateCardEditorPage />} />
          <Route path="/finance/rate-cards/:cardId/test" element={<RateCardTestPage />} />
        </Route>
        <Route path="*" element={<Navigate to="/dashboard" replace />} />
      </Route>
    </Routes>
  );
}
