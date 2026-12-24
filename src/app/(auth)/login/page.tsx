"use client";

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import Image from "next/image";
import { createClient } from "@/lib/supabase/client";
import { resetClientSessionId } from "@/lib/auth/session-client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { UsersRound } from "lucide-react";

// `useSearchParams` opts the component out of static prerendering
// unless it sits under a Suspense boundary. We split the form into
// a child component so the outer page can prerender the chrome
// (background, card frame) while the form hydrates with the query
// string on the client.
export default function LoginPage() {
  return (
    <Suspense fallback={null}>
      <LoginPageInner />
    </Suspense>
  );
}

function LoginPageInner() {
  const searchParams = useSearchParams();
  // Forwarded from `/join/<token>` when the visitor already has an
  // account. After a successful sign-in we send them to the join
  // page to accept rather than to /dashboard.
  const inviteToken = searchParams.get("invite");

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const router = useRouter();
  const supabase = createClient();

  // Mensaje cuando el cierre de sesión fue forzado (inactividad o
  // porque se inició sesión en otro dispositivo).
  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        const reason = window.sessionStorage.getItem("wacrm:logout-reason");
        if (!reason) return;
        window.sessionStorage.removeItem("wacrm:logout-reason");
        if (reason === "inactivity") {
          setError("Tu sesión se cerró luego de 60 minutos sin actividad.");
        } else if (reason === "revoked") {
          setError("Tu sesión se cerró porque se inició sesión en otro dispositivo.");
        }
      } catch {
        // sessionStorage bloqueado
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);

    const { error } = await supabase.auth.signInWithPassword({
      email,
      password,
    });

    if (error) {
      setError(error.message);
      setLoading(false);
      return;
    }

    // Cada login exitoso cuenta como sesión nueva: el registro en
    // `user_sessions` cerrará las demás sesiones activas del usuario.
    resetClientSessionId();
    // Invalida además los refresh tokens de otros dispositivos.
    await supabase.auth.signOut({ scope: "others" }).catch(() => {});

    if (inviteToken) {
      router.push(`/join/${encodeURIComponent(inviteToken)}`);
    } else {
      router.push("/dashboard");
    }
  };

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-background px-4">
      <div aria-hidden="true" className="ambient-glow pointer-events-none absolute inset-0" />
      <p className="absolute bottom-4 left-4 z-10 text-xs text-muted-foreground/50">
        NEXUS CRM
      </p>
      <Card className="relative z-10 w-full max-w-md rounded-2xl border-border bg-card shadow-e2">
        <CardHeader className="items-center justify-items-center text-center">
          {inviteToken ? (
            <div className="mx-auto mb-2 flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-primary to-primary-hover text-primary-foreground shadow-[0_1px_0_0_rgb(255_255_255/0.22)_inset,0_10px_24px_-10px_var(--primary)] ring-1 ring-inset ring-white/15">
              <UsersRound className="h-6 w-6" />
            </div>
          ) : (
            <Image
              src="/brand/nexus-crm-icon.png"
              alt=""
              width={48}
              height={48}
              className="mx-auto mb-2 h-12 w-12 rounded-2xl object-contain shadow-[0_10px_24px_-10px_var(--primary)]"
              priority
            />
          )}
          <CardTitle className="text-xl text-foreground">
            {inviteToken ? "Inicia sesión para aceptar" : "Bienvenido de nuevo"}
          </CardTitle>
          <CardDescription className="text-muted-foreground">
            {inviteToken
              ? "Inicia sesión y te llevaremos a la invitación."
              : "Ingresa tus credenciales para acceder"}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleLogin} className="flex flex-col gap-4">
            {error && (
              <div className="rounded-lg border border-destructive/20 bg-destructive/10 px-4 py-3 text-sm text-destructive">
                {error}
              </div>
            )}

            <div className="flex flex-col gap-2">
              <Label htmlFor="email" className="text-muted-foreground">
                Correo electrónico
              </Label>
              <Input
                id="email"
                type="email"
                placeholder="tu@ejemplo.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                className="border-border bg-muted text-foreground placeholder:text-muted-foreground focus-visible:border-primary focus-visible:ring-primary/20"
              />
            </div>

            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <Label htmlFor="password" className="text-muted-foreground">
                  Contraseña
                </Label>
                <Link
                  href="/forgot-password"
                  className="text-sm text-primary hover:text-primary/80"
                >
                  ¿Olvidaste tu contraseña?
                </Link>
              </div>
              <Input
                id="password"
                type="password"
                placeholder="Ingresa tu contraseña"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                className="border-border bg-muted text-foreground placeholder:text-muted-foreground focus-visible:border-primary focus-visible:ring-primary/20"
              />
            </div>

            <Button
              type="submit"
              disabled={loading}
              className="mt-2 h-10 w-full bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
            >
              {loading ? "Iniciando sesión..." : "Iniciar sesión"}
            </Button>
          </form>

          <p className="mt-6 text-center text-sm text-muted-foreground">
            ¿No tienes cuenta?{" "}
            <Link
              href={
                inviteToken
                  ? `/signup?invite=${encodeURIComponent(inviteToken)}`
                  : "/signup"
              }
              className="text-primary hover:text-primary/80"
            >
              Crear cuenta
            </Link>
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
