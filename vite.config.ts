import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { defineConfig, loadEnv, type Plugin } from 'vite';

const BULAKAN = { lat: 14.7947, lon: 120.8789, name: 'Bulakan' };

function normalizeCityKey(cityName: string): string {
  return cityName.toLowerCase().replace(/\s+/g, '_').replace(/ñ/g, 'n');
}

/** Serve /api/weather in `pnpm run dev` without Wrangler on :8788. */
function localWeatherApi(apiKey: string | undefined): Plugin {
  return {
    name: 'local-weather-api',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = req.url || '';
        if (!url.startsWith('/api/weather')) {
          next();
          return;
        }

        res.setHeader('Content-Type', 'application/json');

        if (!apiKey) {
          res.statusCode = 503;
          res.end(
            JSON.stringify({
              error: 'OpenWeatherMap API key not configured',
              offline: true,
            })
          );
          return;
        }

        try {
          const parsed = new URL(url, 'http://localhost');
          const cityName =
            parsed.searchParams.get('city')?.trim() || BULAKAN.name;
          const { lat, lon } = BULAKAN;

          const currentUrl = `https://api.openweathermap.org/data/2.5/weather?lat=${lat}&lon=${lon}&units=metric&appid=${apiKey}`;
          const forecastUrl = `https://api.openweathermap.org/data/2.5/forecast?lat=${lat}&lon=${lon}&units=metric&appid=${apiKey}`;

          const [currentRes, forecastRes] = await Promise.all([
            fetch(currentUrl),
            fetch(forecastUrl),
          ]);

          if (!currentRes.ok) {
            res.statusCode = currentRes.status;
            res.end(
              JSON.stringify({
                error: `OpenWeather current weather failed (${currentRes.status})`,
              })
            );
            return;
          }

          const currentData = (await currentRes.json()) as {
            name?: string;
            coord?: { lat: number; lon: number };
            weather?: unknown[];
            main?: Record<string, number>;
            visibility?: number;
            wind?: { speed: number; deg?: number };
            clouds?: { all: number };
            rain?: Record<string, number>;
            dt?: number;
            sys?: Record<string, unknown>;
            timezone?: number;
            id?: number;
          };

          let hourly: Array<{
            dt: number;
            temp: number;
            feels_like: number;
            icon: string;
            description: string;
            humidity: number;
            wind_speed: number;
          }> = [];

          if (forecastRes.ok) {
            const forecastJson = (await forecastRes.json()) as {
              list?: Array<{
                dt: number;
                main: { temp: number; feels_like: number; humidity: number };
                weather: Array<{ icon: string; description: string }>;
                wind: { speed: number };
              }>;
            };
            hourly = (forecastJson.list?.slice(0, 8) || []).map(entry => ({
              dt: entry.dt,
              temp: entry.main.temp,
              feels_like: entry.main.feels_like,
              icon: entry.weather[0].icon,
              description: entry.weather[0].description,
              humidity: entry.main.humidity,
              wind_speed: entry.wind.speed,
            }));
          }

          const payload = {
            [normalizeCityKey(cityName)]: {
              name: currentData.name || cityName,
              coordinates: currentData.coord || { lat, lon },
              weather: currentData.weather || [],
              main: currentData.main || {},
              visibility: currentData.visibility || 0,
              wind: currentData.wind || { speed: 0 },
              clouds: currentData.clouds || { all: 0 },
              rain: currentData.rain,
              dt: currentData.dt || Math.floor(Date.now() / 1000),
              sys: currentData.sys || {},
              timezone: currentData.timezone || 0,
              id: currentData.id || 0,
              timestamp: new Date().toISOString(),
              hourly,
            },
          };

          res.statusCode = 200;
          res.end(JSON.stringify(payload));
        } catch (error) {
          res.statusCode = 500;
          res.end(
            JSON.stringify({
              error:
                error instanceof Error
                  ? error.message
                  : 'Weather request failed',
            })
          );
        }
      });
    },
  };
}

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const weatherKey = env.OPENWEATHERMAP_API_KEY;

  return {
    build: {
      outDir: 'dist',
      rollupOptions: {
        output: {
          // Vite 8 bundles with rolldown, which replaced manualChunks with
          // advancedChunks. Groups preserve the previous vendor splits.
          advancedChunks: {
            groups: [
              // React core — loaded on every page
              {
                name: 'vendor-react',
                test: /node_modules[\\/](react|react-dom|react-router|react-router-dom|@remix-run[\\/]router)[\\/]/,
              },
              // Maps — only needed on map pages
              {
                name: 'vendor-leaflet',
                test: /node_modules[\\/](leaflet|react-leaflet)[\\/]/,
              },
              // Charts — only needed on stats/transparency pages
              {
                name: 'vendor-recharts',
                test: /node_modules[\\/]recharts[\\/]/,
              },
              // Search — only needed on search page
              {
                name: 'vendor-search',
                test: /node_modules[\\/](meilisearch|fuse\.js)[\\/]/,
              },
              // i18n — loaded early but large
              {
                name: 'vendor-i18n',
                test: /node_modules[\\/](i18next|react-i18next)[\\/]/,
              },
            ],
          },
        },
      },
    },
    plugins: [react(), tailwindcss(), localWeatherApi(weatherKey)],
    resolve: {
      alias: [
        {
          find: '@',
          replacement: path.resolve(__dirname, 'src'),
        },
      ],
    },
    server: {
      proxy: {
        // Weather is handled by localWeatherApi above; proxy other /api/* to Wrangler.
        '/api': {
          target: 'http://localhost:8788',
          changeOrigin: true,
          bypass(req) {
            if (req.url?.startsWith('/api/weather')) {
              return req.url;
            }
          },
          configure: proxy => {
            // Handle proxy errors (ECONNREFUSED, ECONNRESET, etc.)
            proxy.on(
              'error',
              (
                _err: Error,
                _req: unknown,
                res: {
                  headersSent: boolean;
                  writeHead: (
                    code: number,
                    headers: Record<string, string>
                  ) => void;
                  end: (data: string) => void;
                }
              ) => {
                if (!res.headersSent) {
                  res.writeHead(503, { 'Content-Type': 'application/json' });
                  res.end(
                    JSON.stringify({
                      error: 'API unavailable',
                      offline: true,
                    })
                  );
                }
              }
            );
            // Handle proxy request errors (connection failures)
            proxy.on(
              'proxyReq',
              (proxyReq: {
                on: (event: string, handler: () => void) => void;
              }) => {
                proxyReq.on('error', () => {
                  // Error will be caught by the main error handler above
                });
              }
            );
          },
        },
      },
    },
  };
});
