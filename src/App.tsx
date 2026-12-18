import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Routes, Route, Navigate, useLocation } from "react-router-dom";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { Suspense, lazy } from "react";
import Login from "./pages/Login";
import ResetPassword from "./pages/ResetPassword";
import NotFound from "./pages/NotFound";
import { TeamChat } from "./components/TeamChat";
import { StockExceptionDialog } from "./components/events/StockExceptionDialog";
import { InstallPrompt } from "./components/InstallPrompt";
import { StickyNotesFloatingButton } from "./components/sticky-notes/StickyNotesFloatingButton";
import { SecuritySessionLogger } from "./components/SecuritySessionLogger";

// Lazy-loaded modules
const Home = lazy(() => import("./pages/Home"));
const Index = lazy(() => import("./pages/Index"));
const Events = lazy(() => import("./pages/Events"));
const Chat = lazy(() => import("./pages/Chat"));
const Marketing = lazy(() => import("./pages/Marketing"));
const NewCampaign = lazy(() => import("./pages/NewCampaign"));
const Checkout = lazy(() => import("./pages/Checkout"));
const CustomerRegister = lazy(() => import("./pages/CustomerRegister"));
const TransparentCheckout = lazy(() => import("./pages/TransparentCheckout"));
const POS = lazy(() => import("./pages/POS"));
import { MobileInventoryRedirect } from "./mobile/inventory/MobileInventoryRedirect";
const Inventory = lazy(() => import("./pages/Inventory"));
const MobileInventoryApp = lazy(() => import("./mobile/inventory/MobileInventoryApp"));
const MobilePdvApp = lazy(() => import("./mobile/pdv/MobilePdvApp"));
// Conferência visual da Expedição com dados de teste: só no ambiente de desenvolvimento, fora da versão publicada.
const ExpeditionPackagesGallery = import.meta.env.DEV ? lazy(() => import("./dev/ExpeditionPackagesGallery")) : null;
const ReverseArrivalGallery = import.meta.env.DEV ? lazy(() => import("./dev/ReverseArrivalGallery")) : null;
import { MobilePdvRedirect } from "./mobile/pdv/MobilePdvRedirect";
const InventoryCategories = lazy(() => import("./pages/InventoryCategories"));
const InventoryProductCodes = lazy(() => import("./pages/InventoryProductCodes"));
const ProductStockManager = lazy(() => import("./pages/ProductStockManager"));
const Management = lazy(() => import("./pages/Management"));
const Admin = lazy(() => import("./pages/Admin"));
const AIAgents = lazy(() => import("./pages/AIAgents"));
const LandingPage = lazy(() => import("./pages/LandingPage"));
const BananaLanding = lazy(() => import("./pages/BananaLanding"));
const BananaLandingGV = lazy(() => import("./pages/BananaLandingGV"));
const LiveCommerce = lazy(() => import("./pages/LiveCommerce"));
const DoseTriplaCatalog = lazy(() => import("./pages/DoseTriplaCatalog"));
const StoreCheckout = lazy(() => import("./pages/StoreCheckout"));
const LinkPageView = lazy(() => import("./pages/LinkPageView"));
const VipGroupRedirectPage = lazy(() => import("./pages/VipGroupRedirectPage"));
const LiveRedirectPage = lazy(() => import("./pages/LiveRedirectPage"));
const LiveWhatsAppRedirectPage = lazy(() => import("./pages/LiveWhatsAppRedirectPage"));
const LiveConsumidorLP = lazy(() => import("./pages/LiveConsumidorLP"));
const ConfortoLP = lazy(() => import("./pages/ConfortoLP"));
const VipGoRedirect = lazy(() => import("./pages/VipGoRedirect"));
const RhCandidatePage = lazy(() => import("./pages/RhCandidatePage"));
const VagaPublicPage = lazy(() => import("./pages/VagaPublicPage"));
const LiveOverlay = lazy(() => import("./pages/LiveOverlay"));
const DispatchLinkWizard = lazy(() => import("./pages/dispatch-link/DispatchLinkWizard"));
const PublicTracking = lazy(() => import("./pages/PublicTracking"));
const CentralPublicPage = lazy(() => import("./pages/CentralPublicPage"));

const CatalogLeadPage = lazy(() => import("./pages/CatalogLeadPage"));
const EventCatalogPage = lazy(() => import("./pages/EventCatalogPage"));
const EmailMarketing = lazy(() => import("./pages/EmailMarketing"));
const MetaAudiences = lazy(() => import("./pages/MetaAudiences"));
const LiveOrtopedicosLP = lazy(() => import("./pages/LiveOrtopedicosLP"));
const LiveOrtopedicosAbrilLP = lazy(() => import("./pages/LiveOrtopedicosAbrilLP"));
const PresenterDashboard = lazy(() => import("./pages/PresenterDashboard"));
const LiveteAnotadorDownload = lazy(() => import("./pages/LiveteAnotadorDownload"));
const ReviewReferralPage = lazy(() => import("./pages/ReviewReferralPage"));
const EventLandingView = lazy(() => import("./pages/public/EventLandingView"));
const EventTypebotView = lazy(() => import("./pages/public/EventTypebotView"));
const EventCaptureBuilder = lazy(() => import("./pages/events/EventCaptureBuilder"));
const LiveMemberArea = lazy(() => import("./pages/LiveMemberArea"));
const SelfServiceOrderPage = lazy(() => import("./pages/SelfServiceOrderPage"));
const SelfServiceCartPage = lazy(() => import("./pages/SelfServiceCartPage"));
const LiveCatalogPage = lazy(() => import("./pages/LiveCatalogPage"));
const LiveCatalogPublicPage = lazy(() => import("./pages/LiveCatalogPublicPage"));
const AustpayTestPage = lazy(() => import("./pages/AustpayTestPage"));

const Companies = lazy(() => import("./pages/admin/Companies"));
const FiscalNumbering = lazy(() => import("./pages/admin/FiscalNumbering"));
const FiscalOperations = lazy(() => import("./pages/admin/FiscalOperations"));
const FiscalDocuments = lazy(() => import("./pages/admin/FiscalDocuments"));
const ProductsReview = lazy(() => import("./pages/admin/ProductsReview"));
const CentralRestock = lazy(() => import("./pages/admin/CentralRestock"));

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Sem refetch automático ao voltar para a aba/reconectar:
      // evita "tempestade" de requisições e piscadas de tela.
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      refetchOnMount: false,
      staleTime: 60_000,
      gcTime: 5 * 60_000,
      retry: 1,
    },
  },
});

const LazyFallback = () => (
  <div className="min-h-screen flex items-center justify-center bg-background">
    <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary" />
  </div>
);

function ExchangeDeskRedirect() {
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  params.set("section", "expedition");
  params.set("tab", "trocas");
  return <Navigate to={`/pos?${params.toString()}`} replace />;
}

const App = () => (
  <ErrorBoundary>
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <Toaster />
        <Sonner />
        <InstallPrompt />
        <StockExceptionDialog />
        <BrowserRouter>
          <SecuritySessionLogger />
          <Suspense fallback={<LazyFallback />}>
            <Routes>
              {/* Public routes */}
              <Route path="/login" element={<Login />} />
              <Route path="/reset-password" element={<ResetPassword />} />
              <Route path="/checkout/order/:orderId" element={<TransparentCheckout />} />
              <Route path="/checkout/live" element={<TransparentCheckout />} />
              <Route path="/checkout/:paypalOrderId" element={<Checkout />} />
              <Route path="/checkout-loja/:storeId/:saleId" element={<StoreCheckout />} />
              <Route path="/register/:orderId" element={<CustomerRegister />} />
              <Route path="/lp/conforto" element={<ConfortoLP />} />
              <Route path="/lp/:slug" element={<LandingPage />} />
              <Route path="/rastreio/:codigo" element={<PublicTracking />} />
              <Route path="/central/troca/:token" element={<CentralPublicPage type="troca" />} />
              <Route path="/central/devolucao/:token" element={<CentralPublicPage type="devolucao" />} />


              <Route path="/banana-verao" element={<BananaLanding />} />
              <Route path="/banana-verao-gv" element={<BananaLandingGV />} />
              <Route path="/live" element={<LiveCommerce />} />
              <Route path="/dose-tripla" element={<DoseTriplaCatalog />} />
              <Route path="/catalogo/:slug" element={<DoseTriplaCatalog />} />
              <Route path="/l/:slug" element={<LinkPageView />} />
              <Route path="/cat/:slug" element={<CatalogLeadPage />} />
              <Route path="/evento/:slug" element={<EventCatalogPage />} />
              <Route path="/vip/:slug" element={<VipGroupRedirectPage />} />
              <Route path="/vip/:slug/:code" element={<VipGroupRedirectPage />} />
              <Route path="/ao-vivo/:slug" element={<LiveRedirectPage />} />
              <Route path="/ao-vivo/:slug/:code" element={<LiveRedirectPage />} />
              <Route path="/g/:code" element={<VipGoRedirect />} />
              <Route path="/vaga/:codigo" element={<VagaPublicPage />} />
              <Route path="/rh/candidato/:id" element={<RhCandidatePage />} />
              <Route path="/overlay/:token" element={<LiveOverlay />} />
              <Route path="/d/:codigo" element={<DispatchLinkWizard />} />
              <Route path="/zap/:slug" element={<LiveWhatsAppRedirectPage />} />

              <Route path="/live-consumidor" element={<LiveConsumidorLP />} />

              <Route path="/live-ortopedicos" element={<LiveOrtopedicosLP />} />
              <Route path="/live-ortopedicos-abril" element={<LiveOrtopedicosAbrilLP />} />
              <Route path="/r/:token" element={<ReviewReferralPage />} />
              <Route path="/live/:slug" element={<EventLandingView />} />
              <Route path="/typebot/:slug" element={<EventTypebotView />} />
              <Route path="/minha-area" element={<LiveMemberArea />} />
              <Route path="/minha-area/:slug" element={<LiveMemberArea />} />
              <Route path="/pedido/:eventSlug" element={<SelfServiceOrderPage />} />
              <Route path="/pedido/:eventSlug/carrinho/:orderId" element={<SelfServiceCartPage />} />
              <Route path="/pedido/:eventSlug/catalogo/:token" element={<LiveCatalogPage />} />
              <Route path="/pedido/:eventSlug/vitrine" element={<LiveCatalogPublicPage />} />
              <Route path="/teste-austpay/:token" element={<AustpayTestPage />} />
              <Route path="/events/:eventId/capture" element={<ProtectedRoute requiredModule="events"><EventCaptureBuilder /></ProtectedRoute>} />


              {/* Protected routes */}
              <Route path="/" element={<ProtectedRoute><Home /></ProtectedRoute>} />
              <Route path="/dashboard" element={<ProtectedRoute requiredModule={["dashboard", "events"]}><Index /></ProtectedRoute>} />
              <Route path="/events" element={<ProtectedRoute requiredModule="events"><Events /></ProtectedRoute>} />
              <Route path="/chat" element={<ProtectedRoute requiredModule="chat"><Chat /></ProtectedRoute>} />
              <Route path="/marketing" element={<ProtectedRoute requiredModule="marketing"><Marketing /></ProtectedRoute>} />
              <Route path="/marketing/new" element={<ProtectedRoute requiredModule="marketing"><NewCampaign /></ProtectedRoute>} />
              <Route path="/marketing/email-marketing" element={<ProtectedRoute requiredModule="marketing"><EmailMarketing /></ProtectedRoute>} />
              <Route path="/marketing/publicos-meta" element={<ProtectedRoute requiredModule="marketing"><MetaAudiences /></ProtectedRoute>} />
              <Route path="/expedition" element={<ProtectedRoute requiredModule="expedition"><Navigate to="/pos?section=expedition" replace /></ProtectedRoute>} />
              <Route path="/expedition-beta" element={<ProtectedRoute requiredModule="expedition"><Navigate to="/pos?section=expedition" replace /></ProtectedRoute>} />
              <Route path="/pos" element={<ProtectedRoute requiredModule={["pos", "expedition"]}><MobilePdvRedirect><POS /></MobilePdvRedirect></ProtectedRoute>} />
              <Route path="/m/pdv/*" element={<ProtectedRoute requiredModule={["pos", "expedition"]}><MobilePdvApp /></ProtectedRoute>} />
              <Route path="/inventory" element={<ProtectedRoute requiredModule="inventory"><MobileInventoryRedirect><Inventory /></MobileInventoryRedirect></ProtectedRoute>} />
              <Route path="/m/estoque/*" element={<ProtectedRoute requiredModule="inventory"><MobileInventoryApp /></ProtectedRoute>} />
              <Route path="/inventory/categorias" element={<ProtectedRoute requiredModule="inventory"><InventoryCategories /></ProtectedRoute>} />
              <Route path="/inventory/codigos" element={<ProtectedRoute requiredModule="inventory"><InventoryProductCodes /></ProtectedRoute>} />
              <Route path="/inventory/produto/:masterId/estoque" element={<ProtectedRoute requiredModule="inventory"><ProductStockManager /></ProtectedRoute>} />
              <Route path="/management" element={<ProtectedRoute requiredModule="management"><Management /></ProtectedRoute>} />
              <Route path="/admin" element={<ProtectedRoute requiredModule="admin"><Admin /></ProtectedRoute>} />
              <Route path="/ai-agents" element={<ProtectedRoute requiredModule="admin"><AIAgents /></ProtectedRoute>} />
              <Route path="/presenter/:eventId" element={<ProtectedRoute requiredModule="events"><PresenterDashboard /></ProtectedRoute>} />
              <Route path="/livete-anotador" element={<ProtectedRoute requiredModule="events"><LiveteAnotadorDownload /></ProtectedRoute>} />
              
              <Route path="/admin/companies" element={<ProtectedRoute requiredModule="admin"><Companies /></ProtectedRoute>} />
              <Route path="/admin/fiscal-numbering" element={<ProtectedRoute requiredModule="admin"><FiscalNumbering /></ProtectedRoute>} />
              <Route path="/admin/fiscal-operations" element={<ProtectedRoute requiredModule="admin"><FiscalOperations /></ProtectedRoute>} />
              <Route path="/admin/fiscal-documents" element={<ProtectedRoute requiredModule="admin"><FiscalDocuments /></ProtectedRoute>} />
              <Route path="/admin/nfe-received" element={<Navigate to="/inventory?modo=nfe&nfe=sefaz" replace />} />
              <Route path="/admin/produtos-revisar" element={<ProtectedRoute requiredModule="admin"><ProductsReview /></ProtectedRoute>} />
              <Route path="/atendimento/trocas" element={<ProtectedRoute requiredModule={["pos", "expedition", "management", "admin"]}><ExchangeDeskRedirect /></ProtectedRoute>} />
              <Route path="/admin/produtos-troca" element={<ProtectedRoute requiredModule="admin"><CentralRestock /></ProtectedRoute>} />

              {/* ADD ALL CUSTOM ROUTES ABOVE THE CATCH-ALL "*" ROUTE */}

              {/* ADD ALL CUSTOM ROUTES ABOVE THE CATCH-ALL "*" ROUTE */}
              {ExpeditionPackagesGallery && <Route path="/dev/expedicao-pacotes" element={<ExpeditionPackagesGallery />} />}
              {ReverseArrivalGallery && <Route path="/dev/reversa-chegou" element={<ReverseArrivalGallery />} />}
              <Route path="*" element={<NotFound />} />
            </Routes>
          </Suspense>
          <TeamChat />
          <StickyNotesFloatingButton />
        </BrowserRouter>
      </TooltipProvider>
    </QueryClientProvider>
  </ErrorBoundary>
);

export default App;
