import { RouterProvider } from "react-router"
import { Toaster } from 'sonner'
import { appRouter } from "./app.router"
import { useEffect, type PropsWithChildren } from "react"

import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { ReactQueryDevtools } from '@tanstack/react-query-devtools'
import { toast } from 'sonner';

import { CustomFullScreenLoading } from "./components/custom/CustomFullScreenLoading"
import { useAuthStore } from "./auth/store/auth.store"

import PWABadge from './PWABadge.tsx'

const queryClient = new QueryClient();

const CheckAuthProvider = ({ children }: PropsWithChildren) => {
    const { checkAuthStatus } = useAuthStore();

    const { isLoading } = useQuery({
        queryKey: ['auth'],
        queryFn: checkAuthStatus,
        retry: false,
        refetchInterval: 1000 * 60 * 1.5,
        refetchOnWindowFocus: true
    });

    if (isLoading) return <CustomFullScreenLoading />

    return children;
}


export const TesloShopApp = () => {

    // Registro de BackgroundSync en el SW
    useEffect(() => {
        const registerSync = async () => {
            if ('serviceWorker' in navigator && 'SyncManager' in window) {
                const swReg = await navigator.serviceWorker.ready;
                try {
                    await swReg.sync.register('products-sync-queue');
                    console.log('Sync registrado correctamente');
                } catch (err) {
                    console.error('No se pudo registrar la sync', err);
                }
            }
        }

        registerSync();
    }, []);

    // Registro de SYNC EN UI para detectar conexion y desconexion
    useEffect(() => {
        // --- Notificaciones de conexión/desconexión ---
        const handleOnline = () => toast.success('Conexión restablecida');
        const handleOffline = () => toast.error('Conexión perdida');

        window.addEventListener('online', handleOnline);
        window.addEventListener('offline', handleOffline);

        return () => {
            window.removeEventListener('online', handleOnline);
            window.removeEventListener('offline', handleOffline);
        };
    }, []);

    // Registro para mostrar sincronizacion de mensajes
    useEffect(() => {
        const handleSWMessage = (event: MessageEvent) => {
            console.log('QUE ONDA LOCO')
            const { type, url } = event.data;
            if (type === 'REQUEST_QUEUED') {
                toast.info(`Petición guardada para reintento: ${url}`);
            } else if (type === 'SYNC_SUCCESS') {
                toast.success(`Petición sincronizada con éxito: ${url}`);
            }
        };

        navigator.serviceWorker.addEventListener('message', handleSWMessage);

        return () => {
            navigator.serviceWorker.removeEventListener('message', handleSWMessage);
        };
    }, []);

    return (
        <QueryClientProvider client={queryClient}>
            <Toaster />

            {/* Custom Provider */}
            <CheckAuthProvider>
                <RouterProvider router={appRouter} />
            </CheckAuthProvider>

            <ReactQueryDevtools initialIsOpen={false} />
            <PWABadge />
        </QueryClientProvider>
    )
}
