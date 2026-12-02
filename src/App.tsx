// src/App.tsx
import { Routes, Route, Link, useLocation, Navigate } from 'react-router-dom';
import { useAuth } from './hooks/useAuth';
import { useSettings } from './hooks/useSettings';
import Dashboard from './pages/Dashboard';
import Inventory from './pages/Inventory/InventoryPage';
import CloudCataloguePage from './pages/CloudCataloguePage';
import CloudInventoryPage from './pages/CloudInventoryPage';
import SalesPage from './pages/Sales/SalesPage';
import PurchasePage from './pages/Purchases/PurchasePage';
import UserProfilePage from './pages/Profile/UserProfilePage';
import SettingsPage from './pages/Settings/SettingsPage';
import Reports from './pages/Reports/Reports';
import ProtectedRoute from './components/Auth/ProtectedRoute';
import { AuthProvider } from './contexts/AuthContext';
import { SettingsProvider } from './contexts/SettingsContext';
import UserMenu from './components/Auth/UserMenu';
import LoginPage from './pages/LoginPage';
import WelcomePage from './pages/WelcomePage';
import AdminPage from './pages/Admin/AdminPage';
import HelpSupportPage from './pages/Support/HelpSupportPage';
import ContactUsPage from './pages/Support/ContactUsPage';
import GuidelinePage from './pages/Support/GuidelinePage';
import ResetPassword from './components/Auth/ResetPassword';
import CustomToastContainer from './components/Toast/ToastContainer';
import PWAUpdateNotification from './components/PWA/PWAUpdateNotification';

// Main navigation links - only essential pages
const MAIN_NAV_LINKS = [
  { path: '/dashboard', label: 'Dashboard' },
  { path: '/inventory', label: 'Inventory' },
  { path: '/cloud-catalogue', label: 'Cloud Catalogue' },
  { path: '/cloud-inventory', label: 'Cloud Inventory' },
  { path: '/sales', label: 'Sales Orders' },
  { path: '/purchase', label: 'Purchase Orders' },
  { path: '/reports', label: 'Reports' },
];

// All available routes (for routing purposes)

// NavBar component that uses useAuth - must be inside AuthProvider
function NavBar() {
  const { pathname } = useLocation();
  const { user } = useAuth();
  const { businessInfo } = useSettings();

  if (!user) {
    return null;
  }

  const brandName = businessInfo?.businessName?.trim() || 'NexTrack';

  return (
    <nav className="app-nav">
      <div className="app-nav-inner">
        <div className="app-nav-brand-row">
          <Link to="/dashboard" className="app-brand" title={brandName}>
            <span className="truncate max-w-[40vw] sm:max-w-[20rem]">{brandName}</span>
          </Link>
          <div className="app-nav-links" aria-label="Main navigation">
            {MAIN_NAV_LINKS.map(({ path, label }) => {
              const isActive = pathname === path || pathname.startsWith(path + '/');
              return (
                <Link
                  key={path}
                  to={path}
                  className={`app-nav-link ${isActive ? 'is-active' : ''}`}
                >
                  {label}
                </Link>
              );
            })}
          </div>
          <UserMenu />
        </div>
      </div>
    </nav>
  );
}

// Header component for public pages (Welcome, Login)

function AppContent() {
  const { user, isLoading } = useAuth();

  if (isLoading) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-white via-emerald-50 to-white flex items-center justify-center">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-emerald-600 mx-auto"></div>
          <p className="mt-4 text-gray-600">Loading...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-50">
      {user && <NavBar />}
      <main className={user ? "max-w-7xl mx-auto py-6 sm:px-6 lg:px-8" : ""}>
        <CustomToastContainer />
        <PWAUpdateNotification />
        <Routes>
          {/* Public Routes */}
          <Route path="/" element={
            user ? <Navigate to="/dashboard" replace /> : <WelcomePage />
          } />
          <Route 
            path="/login" 
            element={user ? <Navigate to="/dashboard" replace /> : <LoginPage />} 
          />
          <Route 
            path="/reset-password" 
            element={<ResetPassword />} 
          />
          
          {/* Protected Routes */}
          <Route path="/dashboard" element={
            <ProtectedRoute>
              <Dashboard />
            </ProtectedRoute>
          } />
          <Route path="/inventory" element={
            <ProtectedRoute>
              <Inventory />
            </ProtectedRoute>
          } />
          <Route path="/cloud-catalogue" element={
            <ProtectedRoute>
              <CloudCataloguePage />
            </ProtectedRoute>
          } />
          <Route path="/cloud-inventory" element={
            <ProtectedRoute>
              <CloudInventoryPage />
            </ProtectedRoute>
          } />
          <Route path="/sales" element={
            <ProtectedRoute>
              <SalesPage />
            </ProtectedRoute>
          } />
          <Route path="/sales/history" element={
            <ProtectedRoute>
              <SalesPage initialTab="history" />
            </ProtectedRoute>
          } />
          <Route path="/sales/change-left" element={
            <ProtectedRoute>
              <SalesPage initialTab="changeLeft" />
            </ProtectedRoute>
          } />
          <Route path="/purchase" element={
            <ProtectedRoute>
              <PurchasePage />
            </ProtectedRoute>
          } />
          <Route path="/purchase/history" element={
            <ProtectedRoute>
              <PurchasePage initialTab="history" />
            </ProtectedRoute>
          } />
          <Route path="/reports" element={
            <ProtectedRoute>
              <Reports />
            </ProtectedRoute>
          } />
          <Route path="/profile" element={
            <ProtectedRoute>
              <UserProfilePage />
            </ProtectedRoute>
          } />
          <Route path="/settings" element={
            <ProtectedRoute>
              <SettingsPage />
            </ProtectedRoute>
          } />
          <Route path="/admin" element={
            <ProtectedRoute>
              <AdminPage />
            </ProtectedRoute>
          } />
          {/* Support Routes (Hidden from navbar) */}
          <Route path="/help" element={
            <ProtectedRoute>
              <HelpSupportPage />
            </ProtectedRoute>
          } />
          <Route path="/contact" element={
            <ProtectedRoute>
              <ContactUsPage />
            </ProtectedRoute>
          } />
          <Route path="/guideline" element={
            <ProtectedRoute>
              <GuidelinePage />
            </ProtectedRoute>
          } />
          
          {/* Redirect all unknown routes */}
          <Route path="*" element={<Navigate to={user ? "/dashboard" : "/"} replace />} />
        </Routes>
      </main>
    </div>
  );
}

function App() {
  return (
    <AuthProvider>
      <SettingsProvider>
        <AppContent />
      </SettingsProvider>
    </AuthProvider>
  );
}

export default App;