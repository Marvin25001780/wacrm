"use client"

import Link from 'next/link'
import { ArrowUpRight, UserPlus, Briefcase, Radio, Zap } from 'lucide-react'
import type { ComponentType } from 'react'
import { cn } from '@/lib/utils'

// Quick-action shortcuts. Each navigates to the page that owns the
// relevant "create" flow. We deliberately don't try to auto-open any
// modal on the target page — that'd require touching those pages,
// which is out of scope here.
interface Action {
  label: string
  href: string
  icon: ComponentType<{ className?: string }>
  tint: string
}

const ACTIONS: Action[] = [
  { label: 'Nuevo contacto', href: '/contacts', icon: UserPlus, tint: 'text-primary' },
  { label: 'Nuevo negocio', href: '/pipelines', icon: Briefcase, tint: 'text-blue-600' },
  { label: 'Nueva emisión', href: '/broadcasts/new', icon: Radio, tint: 'text-amber-600' },
  { label: 'Nueva automatización', href: '/automations/new', icon: Zap, tint: 'text-primary' },
]

export function QuickActions() {
  return (
    // Una sola pieza con separadores de 1px en vez de cuatro tarjetas
    // idénticas: las acciones se leen como una barra, no como cuatro
    // widgets que compiten por atención.
    <section className="overflow-hidden rounded-xl border border-border bg-border">
      <div className="grid grid-cols-2 gap-px sm:grid-cols-4">
        {ACTIONS.map((a) => {
          const Icon = a.icon
          return (
            <Link
              key={a.href}
              href={a.href}
              className="group flex items-center gap-3 bg-card px-4 py-3.5 transition-colors hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none"
            >
              <span
                className={cn(
                  'flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-muted',
                  a.tint,
                )}
              >
                <Icon className="h-4 w-4" />
              </span>
              <span className="min-w-0 flex-1 text-sm font-medium text-foreground">
                {a.label}
              </span>
              <ArrowUpRight
                aria-hidden
                className="size-3.5 shrink-0 -translate-x-1 text-muted-foreground opacity-0 transition-all group-hover:translate-x-0 group-hover:opacity-100"
              />
            </Link>
          )
        })}
      </div>
    </section>
  )
}
