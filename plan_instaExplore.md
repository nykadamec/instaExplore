# Rozsáhlý plán implementace Instagram Explore Scraperu

## Fáze 1: Základní nastavení a konfigurace

### 1.1 Environment soubory a konfigurace
**Úkol: Vytvořit .env.example a .env soubory**
- **`.env.example`** - šablona s komentáři vysvětlujícími každý parametr
- **`.env`** - lokální soubor s reálnými credentials (bude v .gitignore)
- Struktura:
  ```
  # Instagram Credentials pro lokální vývoj
  instagram_user=vas_username
  instagram_pass=vas_heslo
  
  # Nastavení scraperu
  max_posts=100
  scroll_delay=2000
  login_timeout=30000
  
  # Browser nastavení
  headless=false
  viewport_width=1366
  viewport_height=768
  ```

**Úkol: Aktualizovat .gitignore**
- Přidat `.env` a `.env.local`
- Přidat `instagram_cookies.json` pro případné ukládání session

**Úkol: Přidat dotenv dependency**
- `npm install dotenv`
- Přidat do package.json dependencies

### 1.2 Input Schema redesign
**Kompletní přepsání `.actor/input_schema.json`:**
```json
{
    "title": "Instagram Explore Image Scraper",
    "description": "Scrapes images from Instagram Explore page after login",
    "type": "object",
    "schemaVersion": 1,
    "properties": {
        "instagram_user": {
            "title": "Instagram Username",
            "type": "string",
            "description": "Instagram username for login. Required for Apify runtime, optional for local (will use .env)",
            "editor": "textfield",
            "prefill": ""
        },
        "instagram_pass": {
            "title": "Instagram Password",
            "type": "string", 
            "description": "Instagram password for login. Required for Apify runtime, optional for local (will use .env)",
            "editor": "textfield",
            "isSecret": true,
            "prefill": ""
        },
        "max_posts": {
            "title": "Maximum Posts to Scrape",
            "type": "integer",
            "description": "Maximum number of image posts to scrape from explore page",
            "default": 50,
            "minimum": 1,
            "maximum": 1000,
            "editor": "number"
        },
        "scroll_delay": {
            "title": "Scroll Delay (ms)",
            "type": "integer",
            "description": "Delay between scroll actions in milliseconds",
            "default": 2000,
            "minimum": 500,
            "maximum": 10000,
            "editor": "number"
        },
        "headless": {
            "title": "Headless Mode",
            "type": "boolean",
            "description": "Run browser in headless mode (recommended for production)",
            "default": true,
            "editor": "checkbox"
        },
        "session_persistence": {
            "title": "Persist Session",
            "type": "boolean", 
            "description": "Save login session for faster subsequent runs",
            "default": false,
            "editor": "checkbox"
        },
        "proxy_country": {
            "title": "Proxy Country",
            "type": "string",
            "description": "Country code for proxy rotation (e.g., US, GB, DE)",
            "default": "US",
            "editor": "textfield"
        }
    },
    "required": []
}
```

## Fáze 2: Core implementace - Main.js

### 2.1 Detekce běhového prostředí
**Nová struktura `src/main.js`:**
```javascript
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
```

### 2.2 Konfigurace crawleru
**Pokročilá konfigurace:**
```javascript
const createCrawlerConfig = (input, credentials) => {
    const proxyConfiguration = isApify ? 
        await Actor.createProxyConfiguration({
            country: input.proxy_country || 'US',
            groups: ['RESIDENTIAL']
        }) : null;

    return {
        proxyConfiguration,
        requestHandler: router,
        launchContext: {
            launchOptions: {
                headless: input.headless ?? (isApify ? true : false),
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
                    width: input.viewport_width || 1366,
                    height: input.viewport_height || 768
                }
            },
            // Session persistence
            persistCookiesPerSession: input.session_persistence ?? false,
            sessionPoolOptions: {
                maxPoolSize: 10,
                sessionOptions: {
                    userData: {
                        credentials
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
    };
};
```

## Fáze 3: Routes.js - Kompletní přepsání

### 3.1 Router struktura
**Nové handlery:**
- `LOGIN` - Přihlašovací proces
- `EXPLORE` - Scrapování explore stránky  
- `POST_DETAIL` - Detailní extrakce postů
- `ERROR` - Error handling

### 3.2 Login handler implementace
```javascript
router.addHandler('LOGIN', async ({ page, log, request, session }) => {
    const { username, password } = request.userData;
    
    try {
        log.info('Starting Instagram login process');
        
        // Navigate to login page
        await page.goto('https://www.instagram.com/', {
            waitUntil: 'networkidle2',
            timeout: 30000
        });
        
        // Wait for login form
        await page.waitForSelector('input[name="username"]', {
            timeout: 10000
        });
        
        // Handle cookie consent if present
        const cookieButton = await page.$('button[aria-label="Allow all cookies"]');
        if (cookieButton) {
            await cookieButton.click();
            await page.waitForTimeout(1000);
        }
        
        // Fill login form
        await page.type('input[name="username"]', username, {
            delay: 100
        });
        await page.type('input[name="password"]', password, {
            delay: 100
        });
        
        // Submit login
        await page.click('button[type="submit"]');
        
        // Wait for navigation after login
        await page.waitForNavigation({
            waitUntil: 'networkidle2',
            timeout: 30000
        });
        
        // Check for login errors
        const loginError = await page.$('p[id="slfErrorAlert"]');
        if (loginError) {
            const errorText = await loginError.textContent();
            throw new Error(`Login failed: ${errorText}`);
        }
        
        // Check for 2FA or verification
        const verificationNeeded = await page.$('input[name="verificationCode"]');
        if (verificationNeeded) {
            throw new Error('2FA verification required - not supported in this version');
        }
        
        // Check for successful login
        const homeIcon = await page.$('svg[aria-label="Home"]');
        if (!homeIcon) {
            throw new Error('Login verification failed - unable to confirm successful login');
        }
        
        log.info('Successfully logged into Instagram');
        
        // Save session if enabled
        if (session) {
            session.userData.isLoggedIn = true;
        }
        
        // Navigate to explore page
        await page.goto('https://www.instagram.com/explore/', {
            waitUntil: 'networkidle2',
            timeout: 30000
        });
        
        // Add explore page to queue
        await requestQueue.addRequest({
            url: 'https://www.instagram.com/explore/',
            userData: {
                label: 'EXPLORE',
                maxPosts: request.userData.maxPosts || 50,
                scrollDelay: request.userData.scrollDelay || 2000
            }
        });
        
    } catch (error) {
        log.error('Login process failed', {
            error: error.message,
            url: page.url()
        });
        
        // Mark session as bad
        if (session) {
            session.markBad();
        }
        
        throw error;
    }
});
```

### 3.3 Explore handler implementace
```javascript
router.addHandler('EXPLORE', async ({ page, log, request, requestQueue }) => {
    const { maxPosts, scrollDelay } = request.userData;
    let scrapedPosts = 0;
    let lastHeight = 0;
    let noNewContentCount = 0;
    
    try {
        log.info(`Starting to scrape explore page for ${maxPosts} image posts`);
        
        // Wait for content to load
        await page.waitForSelector('article', {
            timeout: 10000
        });
        
        while (scrapedPosts < maxPosts && noNewContentCount < 3) {
            // Get all post links
            const postLinks = await page.$$eval('article a[href*="/p/"]', 
                links => links.map(link => link.href).filter((href, index, self) => self.indexOf(href) === index)
            );
            
            log.info(`Found ${postLinks.length} unique post links`);
            
            // Process new posts
            for (const postUrl of postLinks) {
                if (scrapedPosts >= maxPosts) break;
                
                // Add to queue for detailed scraping
                await requestQueue.addRequest({
                    url: postUrl,
                    userData: {
                        label: 'POST_DETAIL'
                    }
                });
                
                scrapedPosts++;
            }
            
            // Scroll down to load more content
            const currentHeight = await page.evaluate(() => document.body.scrollHeight);
            
            if (currentHeight === lastHeight) {
                noNewContentCount++;
                log.info(`No new content loaded (attempt ${noNewContentCount}/3)`);
            } else {
                noNewContentCount = 0;
                lastHeight = currentHeight;
            }
            
            await page.evaluate(() => {
                window.scrollTo(0, document.body.scrollHeight);
            });
            
            // Wait for new content to load
            await page.waitForTimeout(scrollDelay);
        }
        
        log.info(`Explore scraping completed. Queued ${scrapedPosts} posts for detailed extraction`);
        
    } catch (error) {
        log.error('Explore scraping failed', {
            error: error.message,
            postsScraped: scrapedPosts
        });
        throw error;
    }
});
```

### 3.4 Post detail handler implementace
```javascript
router.addHandler('POST_DETAIL', async ({ page, log, request }) => {
    try {
        log.info(`Processing post: ${request.url}`);
        
        await page.goto(request.url, {
            waitUntil: 'networkidle2',
            timeout: 30000
        });
        
        // Check if it's an image post (not video)
        const isVideo = await page.$('video');
        if (isVideo) {
            log.info('Skipping video post');
            return;
        }
        
        // Extract post data
        const postData = await page.evaluate(() => {
            const getImageData = () => {
                const img = document.querySelector('article img[srcset*="jpg"]');
                if (!img) return null;
                
                // Get highest resolution image
                const srcset = img.getAttribute('srcset');
                const sources = srcset.split(',').map(s => {
                    const [url, width] = s.trim().split(' ');
                    return { url, width: parseInt(width) };
                });
                
                const highestRes = sources.reduce((prev, curr) => 
                    curr.width > prev.width ? curr : prev
                );
                
                return highestRes.url;
            };
            
            const getCaption = () => {
                const captionElement = document.querySelector('h1 + div span');
                return captionElement ? captionElement.textContent.trim() : '';
            };
            
            const getUsername = () => {
                const usernameElement = document.querySelector('a[href*="/"] h2');
                return usernameElement ? usernameElement.textContent.trim() : '';
            };
            
            const getLikes = () => {
                const likesElement = document.querySelector('span[title*="likes"]');
                if (likesElement) {
                    const title = likesElement.getAttribute('title');
                    return parseInt(title.replace(/[^0-9]/g, ''));
                }
                
                // Alternative selector
                const likesText = document.querySelector('button span');
                if (likesText && likesText.textContent.includes('likes')) {
                    return parseInt(likesText.textContent.replace(/[^0-9]/g, ''));
                }
                
                return 0;
            };
            
            const getComments = () => {
                const commentsElement = document.querySelector('span[title*="comments"]');
                if (commentsElement) {
                    const title = commentsElement.getAttribute('title');
                    return parseInt(title.replace(/[^0-9]/g, ''));
                }
                return 0;
            };
            
            const getTimestamp = () => {
                const timeElement = document.querySelector('time');
                return timeElement ? timeElement.getAttribute('datetime') : '';
            };
            
            return {
                image_url: getImageData(),
                caption: getCaption(),
                username: getUsername(),
                likes: getLikes(),
                comments: getComments(),
                timestamp: getTimestamp(),
                post_url: window.location.href,
                scraped_at: new Date().toISOString()
            };
        });
        
        // Validate extracted data
        if (!postData.image_url) {
            log.warning('No image found in post, skipping');
            return;
        }
        
        // Save to dataset
        await Dataset.pushData(postData);
        
        log.info(`Successfully scraped image post from ${postData.username}`, {
            likes: postData.likes,
            comments: postData.comments
        });
        
    } catch (error) {
        log.error('Failed to process post detail', {
            error: error.message,
            url: request.url
        });
        throw error;
    }
});
```

## Fáze 4: Error handling a robustnost

### 4.1 Comprehensive error handling
**Error scénáře:**
- Login failures (wrong credentials, 2FA, account locked)
- Rate limiting a IP bans
- Network timeouts
- Instagram UI changes
- Missing elements
- Session expiration

**Implementace:**
```javascript
const handleLoginError = async (error, page, log) => {
    if (error.message.includes('Login failed')) {
        // Check for specific error types
        const suspendedAccount = await page.$('div[role="alert"]');
        if (suspendedAccount) {
            throw new Error('Account suspended or blocked');
        }
        
        const checkpointRequired = await page.$('h2:contains("Checkpoint Required")');
        if (checkpointRequired) {
            throw new Error('Instagram checkpoint required - manual verification needed');
        }
    }
    
    throw error;
};

const handleRateLimit = async (page, log) => {
    const rateLimitElement = await page.$('div:contains("Too many requests")');
    if (rateLimitElement) {
        log.warning('Rate limit detected, waiting...');
        await page.waitForTimeout(60000); // Wait 1 minute
        return true;
    }
    return false;
};
```

### 4.2 Retry mechanism
```javascript
const retryOperation = async (operation, maxRetries = 3, delay = 5000) => {
    for (let i = 0; i < maxRetries; i++) {
        try {
            return await operation();
        } catch (error) {
            if (i === maxRetries - 1) throw error;
            
            log.warning(`Operation failed, retrying in ${delay}ms (attempt ${i + 1}/${maxRetries})`);
            await page.waitForTimeout(delay);
            delay *= 2; // Exponential backoff
        }
    }
};
```

## Fáze 5: Optimalizace a výkon

### 5.1 Browser optimalizace
- User agent rotation
- Viewport randomization
- Mouse movement simulation
- Typing humanization
- Cookie management

### 5.2 Data optimalizace
- Deduplication postů
- Efficient scrolling
- Memory management
- Concurrent request handling

## Fáze 6: Dokumentace a testing

### 6.1 README.md aktualizace
- Installation instructions
- Usage examples (local + Apify)
- Configuration options
- Troubleshooting guide
- API documentation

### 6.2 Testing strategie
- Unit tests pro utility funkce
- Integration tests pro login flow
- E2E tests pro kompletní scraping
- Error scenario testing

---

## Apify Only Implementation (Current Focus)

Pro okamžitou implementaci na Apify platformě se zaměříme na:

1. **Input Schema** - Kompletní přepsání pro Instagram credentials
2. **Main.js** - Apify-specific konfigurace bez .env závislostí
3. **Routes.js** - Implementace LOGIN, EXPLORE, POST_DETAIL handlerů
4. **Error handling** - Robustní zpracování Instagram specifických chyb
5. **Data extraction** - Filtrace pouze obrázků, kompletní metadata

Tento přístup zajistí funkčnost na Apify platformě s možností pozdějšího rozšíření pro lokální vývoj.