'use client'

import Link from 'next/link'
import { RefreshCw, TriangleAlert } from 'lucide-react'

import { Button } from '@/components/ui/button'

/**
 * Límite de error del panel. Evita la pantalla en blanco cuando una
 * ruta falla en el cliente y ofrece la acción útil: reintentar sin
 * perder la navegación.
 */
export default function DashboardError({
  error,
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  return (
    <div className="flex min-h-[60vh] items-center justify-center">
      <div className="w-full max-w-md rounded-xl border border-border bg-card p-6 text-center shadow-e2">
        <div className="mx-auto flex size-12 items-center justify-center rounded-full bg-destructive/10 text-destructive">
          <TriangleAlert className="size-6" />
        </div>
        <h1 className="mt-4 text-lg font-semibold text-foreground">
          No se pudo cargar esta pantalla
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Puede ser un corte de conexión. Vuelve a intentarlo; tus datos no se
          modificaron.
        </p>

        <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
          <Button type="button" onClick={reset}>
            <RefreshCw className="size-4" />
            Reintentar
          </Button>
          <Button variant="outline" render={<Link href="/dashboard" />}>
            Ir al panel
          </Button>
        </div>

        {error.digest ? (
          <p className="mt-4 text-xs text-muted-foreground">
            Referencia: <span className="font-mono">{error.digest}</span>
          </p>
        ) : null}
      </div>
    </div>
  )
}
