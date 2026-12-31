import type { Config } from "tailwindcss";

export default {
  darkMode: ["class"],
  content: ["./pages/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}", "./app/**/*.{ts,tsx}", "./src/**/*.{ts,tsx}"],
  prefix: "",
  theme: {
    container: {
      center: true,
      padding: "1rem",
      screens: {
        "2xl": "1600px",
      },
    },
    extend: {
      fontFamily: {
        sans: ['Inter', 'system-ui', 'sans-serif'],
      },
      colors: {
        border: "hsl(var(--border))",
        input: "hsl(var(--input))",
        ring: "hsl(var(--ring))",
        background: "hsl(var(--background))",
        foreground: "hsl(var(--foreground))",
        cashback: {
          DEFAULT: "hsl(var(--cashback))",
          foreground: "hsl(var(--cashback-foreground))",
        },
        primary: {
          DEFAULT: "hsl(var(--primary))",
          foreground: "hsl(var(--primary-foreground))",
        },
        secondary: {
          DEFAULT: "hsl(var(--secondary))",
          foreground: "hsl(var(--secondary-foreground))",
        },
        destructive: {
          DEFAULT: "hsl(var(--destructive))",
          foreground: "hsl(var(--destructive-foreground))",
        },
        muted: {
          DEFAULT: "hsl(var(--muted))",
          foreground: "hsl(var(--muted-foreground))",
        },
        whatsapp: { DEFAULT: "hsl(var(--whatsapp))", foreground: "hsl(var(--whatsapp-foreground))" },
        accent: {
          DEFAULT: "hsl(var(--accent))",
          foreground: "hsl(var(--accent-foreground))",
        },
        popover: {
          DEFAULT: "hsl(var(--popover))",
          foreground: "hsl(var(--popover-foreground))",
        },
        card: {
          DEFAULT: "hsl(var(--card))",
          foreground: "hsl(var(--card-foreground))",
        },
        sidebar: {
          DEFAULT: "hsl(var(--sidebar-background))",
          foreground: "hsl(var(--sidebar-foreground))",
          primary: "hsl(var(--sidebar-primary))",
          "primary-foreground": "hsl(var(--sidebar-primary-foreground))",
          accent: "hsl(var(--sidebar-accent))",
          "accent-foreground": "hsl(var(--sidebar-accent-foreground))",
          border: "hsl(var(--sidebar-border))",
          ring: "hsl(var(--sidebar-ring))",
        },
        "note-highlight": { DEFAULT: "hsl(var(--note-highlight))", foreground: "hsl(var(--note-highlight-foreground))" },
        pos: {
          black: "hsl(var(--pos-black))",
          yellow: "hsl(var(--pos-yellow))",
          orange: "hsl(var(--pos-orange))",
          white: "hsl(var(--pos-white))",
          "yellow-muted": "hsl(var(--pos-yellow-muted))",
          "orange-muted": "hsl(var(--pos-orange-muted))",
          sidebar: "hsl(var(--pos-sidebar))",
          "sidebar-hover": "hsl(var(--pos-sidebar-hover))",
          card: "hsl(var(--pos-card))",
          elevated: "hsl(var(--pos-elevated))",
          border: "hsl(var(--pos-border))",
        },
        exp: {
          new: "hsl(var(--exp-new))",
          prep: "hsl(var(--exp-prep))",
          pick: "hsl(var(--exp-pick))",
          check: "hsl(var(--exp-check))",
          done: "hsl(var(--exp-done))",
        },
        stage: {
          "pre-sale": "hsl(var(--stage-pre-sale))",
          incomplete: "hsl(var(--stage-incomplete))",
          "awaiting-confirm": "hsl(var(--stage-awaiting-confirm))",
          new: "hsl(var(--stage-new))",
          contacted: "hsl(var(--stage-contacted))",
          "no-response": "hsl(var(--stage-no-response))",
          awaiting: "hsl(var(--stage-awaiting))",
          paid: "hsl(var(--stage-paid))",
          shipped: "hsl(var(--stage-shipped))",
          cancelled: "hsl(var(--stage-cancelled))",
          "collect-next-day": "hsl(var(--stage-collect-next-day))",
          "awaiting-shipping": "hsl(var(--stage-awaiting-shipping))",
          "awaiting-mototaxi": "hsl(var(--stage-awaiting-mototaxi))",
          "awaiting-pickup": "hsl(var(--stage-awaiting-pickup))",
          completed: "hsl(var(--stage-completed))",
        },
      },
      borderRadius: {
        lg: "var(--radius)",
        md: "calc(var(--radius) - 2px)",
        sm: "calc(var(--radius) - 4px)",
      },
      boxShadow: {
        'card': 'var(--shadow-card)',
        'kanban': 'var(--shadow-kanban)',
      },
      keyframes: {
        "accordion-down": {
          from: { height: "0" },
          to: { height: "var(--radix-accordion-content-height)" },
        },
        "accordion-up": {
          from: { height: "var(--radix-accordion-content-height)" },
          to: { height: "0" },
        },
        "slide-in-right": {
          from: { transform: "translateX(100%)", opacity: "0" },
          to: { transform: "translateX(0)", opacity: "1" },
        },
        "fade-in": {
          from: { opacity: "0" },
          to: { opacity: "1" },
        },
        "scale-in": {
          from: { transform: "scale(0.95)", opacity: "0" },
          to: { transform: "scale(1)", opacity: "1" },
        },
      },
      animation: {
        "accordion-down": "accordion-down 0.2s ease-out",
        "accordion-up": "accordion-up 0.2s ease-out",
        "slide-in-right": "slide-in-right 0.3s ease-out",
        "fade-in": "fade-in 0.2s ease-out",
        "scale-in": "scale-in 0.2s ease-out",
      },
    },
  },
  plugins: [require("tailwindcss-animate")],
} satisfies Config;
