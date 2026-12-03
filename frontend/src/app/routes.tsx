import { lazy, Suspense, useEffect } from "react"
import { createBrowserRouter, Outlet, useLocation } from "react-router"
import Navbar from "../components/layout/Navbar"
import Home from "../pages/Home"
import Discover from "../pages/Discover"
import Search from "../pages/Search"
import ForYou from "../pages/ForYou"
import Wishlist from "../pages/Wishlist"
import Watchlist from "../pages/Watchlist"
import Alerts from "../pages/Alerts"
import Profile from "../pages/Profile"
import Settings from "../pages/Settings"
import Login from "../pages/Login"

import FloatingAssistantButton from "../components/ui/FloatingAssistantButton"
import Footer from "../components/layout/Footer"

// Lazy-load heavy secondary routes (Admin Console, AI Assistant, Analytics, Compare, ProductDetail)
const ProductDetail = lazy(() => import("../pages/ProductDetail"))
const Compare = lazy(() => import("../pages/Compare"))
const PriceIntelligence = lazy(() => import("../pages/PriceIntelligence"))
const AIAssistant = lazy(() => import("../pages/AIAssistant"))
const Admin = lazy(() => import("../pages/Admin"))

function RouteFallback() {
  return (
    <div className="min-h-[60vh] flex items-center justify-center">
      <div className="w-8 h-8 border-2 border-indigo-600 border-t-transparent rounded-full animate-spin" />
    </div>
  )
}

function ScrollToTop() {
  const { pathname } = useLocation()
  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: "instant" })
  }, [pathname])
  return null
}

function Root() {
  return (
    <div className="min-h-screen flex flex-col bg-[#f4f6fb]">
      <ScrollToTop />
      <Navbar />
      <main className="flex-1 pb-16 lg:pb-0">
        <Suspense fallback={<RouteFallback />}>
          <Outlet />
        </Suspense>
      </main>
      <Footer />
      <FloatingAssistantButton />
    </div>
  )
}

function AuthLayout() {
  return <Outlet />
}

export const router = createBrowserRouter([
  {
    path: "/",
    Component: Root,
    children: [
      { index: true, Component: Home },
      { path: "discover", Component: Discover },
      { path: "search", Component: Search },
      { path: "product/:id", Component: ProductDetail },
      { path: "compare", Component: Compare },
      { path: "price-intelligence", Component: PriceIntelligence },
      { path: "ai", Component: AIAssistant },
      { path: "assistant", Component: AIAssistant },
      { path: "shopping-assistant", Component: AIAssistant },
      { path: "for-you", Component: ForYou },
      { path: "wishlist", Component: Wishlist },
      { path: "watchlist", Component: Watchlist },
      { path: "alerts", Component: Alerts },
      { path: "profile", Component: Profile },
      { path: "settings", Component: Settings },
      { path: "admin", Component: Admin },
    ],
  },
  {
    Component: AuthLayout,
    children: [
      { path: "login", Component: Login },
      { path: "signup", Component: Login },
      { path: "auth/callback", Component: Login },
    ],
  },
])
