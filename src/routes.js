import { createPuppeteerRouter, Dataset } from 'crawlee';

export const router = createPuppeteerRouter();

// Error handling utilities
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

const retryOperation = async (operation, maxRetries = 3, delay = 5000, log, page) => {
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

// LOGIN handler - handles Instagram authentication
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
        await page.waitForSelector('input[aria-label*="Phone number, username, or email"]', {
            timeout: 10000
        });
        
        // Handle cookie consent if present
        const cookieButton = await page.$('button[aria-label="Allow all cookies"]');
        if (cookieButton) {
            await cookieButton.click();
            await page.waitForTimeout(1000);
        }
        
        // Fill login form
        await page.type('input[aria-label*="Phone number, username, or email"]', username, {
            delay: 100
        });
        await page.type('input[aria-label="Password"]', password, {
            delay: 100
        });
        
        // Submit login
        await page.click('button:has-text("Log in")');
        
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
        await enqueueLinks({
            urls: ['https://www.instagram.com/explore/'],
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

// EXPLORE handler - scrapes the Instagram explore page
router.addHandler('EXPLORE', async ({ page, log, request, enqueueLinks }) => {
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
                await enqueueLinks({
                    urls: [postUrl],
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

// POST_DETAIL handler - extracts detailed information from individual posts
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

// ERROR handler - for handling errors and retrying
router.addHandler('ERROR', async ({ page, log, request }) => {
    log.error(`Error processing request: ${request.url}`, {
        error: request.errorMessages,
        retryCount: request.retryCount
    });
});
