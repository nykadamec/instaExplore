// Import dependencies
import { Actor } from 'apify';
import { PuppeteerCrawler } from 'crawlee';
import { router } from './routes.js';
import dotenv from 'dotenv';

// Load environment variables for local development
dotenv.config();

// Environment detection
const isLocal = !process.env.APIFY_ACTOR_ID;
const isApify = !!process.env.APIFY_ACTOR_ID;

// Credential management
const getCredentials = (input) => {
    if (isLocal) {
        // Local development - use .env
        const user = process.env.instagram_user;
        const pass = process.env.instagram_pass;
        
        if (!user || !pass) {
            throw new Error('Missing Instagram credentials in .env file');
        }
        
        return { user, pass };
    } else {
        // Apify runtime - use input
        const user = input?.instagram_user;
        const pass = input?.instagram_pass;
        
        if (!user || !pass) {
            throw new Error('Missing Instagram credentials in input');
        }
        
        return { user, pass };
    }
};

// The init() call configures the Actor for its environment.
await Actor.init();

// Get input from Actor
const input = await Actor.getInput();

// Get credentials based on environment
const credentials = getCredentials(input);

// Validate input parameters
const maxPosts = input?.max_posts || 50;
const scrollDelay = input?.scroll_delay || 2000;
const headless = input?.headless ?? (isApify ? true : false);
const sessionPersistence = input?.session_persistence ?? false;
const proxyCountry = input?.proxy_country || 'US';

// Create proxy configuration for Apify runtime
const proxyConfiguration = isApify ? 
    await Actor.createProxyConfiguration({
        groups: ['RESIDENTIAL'],
        countryCodes: [proxyCountry]
    }) : null;

// Create crawler configuration
const createCrawlerConfig = () => ({
    proxyConfiguration,
    requestHandler: router,
    launchContext: {
        launchOptions: {
            headless,
            args: [
                '--disable-gpu',
                '--no-sandbox',
                '--disable-setuid-sandbox',
                '--disable-dev-shm-usage',
                '--disable-accelerated-2d-canvas',
                '--no-first-run',
                '--no-zygote',
                '--disable-gpu',
                '--disable-background-timer-throttling',
                '--disable-backgrounding-occluded-windows',
                '--disable-renderer-backgrounding',
                '--disable-features=TranslateUI',
                '--disable-ipc-flooding-protection',
                '--window-size=1366,768'
            ],
            defaultViewport: {
                width: input?.viewport_width || 1366,
                height: input?.viewport_height || 768
            }
        },
        // Session persistence
        persistCookiesPerSession: sessionPersistence,
        sessionPoolOptions: {
            maxPoolSize: 10,
            sessionOptions: {
                userData: {
                    ...credentials,
                    isLoggedIn: false
                }
            }
        }
    },
    // Navigation timeouts
    navigationTimeoutSecs: 60,
    requestHandlerTimeoutSecs: 180,
    // Error handling
    maxRequestRetries: 3,
    maxSessionRotations: 5,
    failedRequestHandler: async ({ request, log }) => {
        log.error(`Request failed: ${request.url}`, {
            error: request.errorMessages,
            retryCount: request.retryCount
        });
    }
});

// Create crawler with configuration
const crawler = new PuppeteerCrawler(createCrawlerConfig());

// Create initial login request
const startUrls = [{
    url: 'https://www.instagram.com/',
    userData: {
        label: 'LOGIN',
        username: credentials.user,
        password: credentials.pass,
        maxPosts,
        scrollDelay
    }
}];

// Run the crawler
await crawler.run(startUrls);

// Gracefully exit
await Actor.exit();
