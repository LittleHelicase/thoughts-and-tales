(function () {
    const canvas = document.getElementById('sky-canvas');
    if (!canvas) {
        console.error("Canvas #sky-canvas not found!");
        return;
    }

    const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
    if (!gl) {
        console.warn('WebGL not supported');
        return;
    }

    // Vertex Shader: Fullscreen Quad
    const vsSource = `
        attribute vec2 position;
        varying vec2 v_uv;
        void main() {
            v_uv = position;
            gl_Position = vec4(position, 0.0, 1.0);
        }
    `;

    // Fragment Shader: Atmospheric Scattering
    const fsSource = `
        #ifdef GL_FRAGMENT_PRECISION_HIGH
        precision highp float;
        #else
        precision mediump float;
        #endif

        uniform vec2 u_resolution;
        uniform float u_time;
        uniform vec2 u_sun_pos;
        uniform sampler2D u_trees;
        varying vec2 v_uv;

        // Normalized Constants (R = 1.0)
        const float EARTH_RADIUS = 1.0;
        const float ATMOSPHERE_RADIUS = 1.025; // ~160km atmosphere for better visuals
        
        // Coefficients scaled by 6371000
        const vec3 RAYLEIGH_COEFF = vec3(35.0, 82.8, 142.7); 
        const float MIE_COEFF = 133.8;
        
        const float RAYLEIGH_SCALE_HEIGHT = 0.0125; // 8km / 6371km * 10
        // Actually, if we scaled R to 1, scale height is 8/6371 = 0.001255.
        // Let's use 0.0015 for slightly thicker atmosphere look
        const float H_R = 0.0015;
        const float H_M = 0.0003; // 1.2km / 6371km ~ 0.0002

        const float G = 0.76; 

        const int STEPS = 12; // Increased steps slightly for quality

        // Ray-Sphere intersection
        vec2 raySphere(vec3 ro, vec3 rd, float r) {
            float b = dot(ro, rd);
            float c = dot(ro, ro) - r * r;
            float h = b * b - c;
            if (h < 0.0) return vec2(-1.0);
            h = sqrt(h);
            return vec2(-b - h, -b + h);
        }

        void main() {
            vec2 uv = gl_FragCoord.xy / u_resolution.xy;
            float aspect = u_resolution.x / u_resolution.y;
            vec2 p = v_uv; 
            p.x *= aspect;

            // Camera setup
            // Viewer at 1.0001 (approx 600m above ground, safer for float precision than 1m)
            vec3 ro = vec3(0.0, 1.0001, 0.0); 
            vec3 rd = normalize(vec3(p.x, p.y + 0.5, -1.0)); 

            // Sun Direction
            vec3 sunDir = normalize(vec3(u_sun_pos, -1.0)); 

            // Exact geometric Earth horizon for camera at ro = (0, 1.0001, 0)
            float tanDip = sqrt(ro.y * ro.y - EARTH_RADIUS * EARTH_RADIUS) / EARTH_RADIUS;
            float horizonY = -0.5 - tanDip * sqrt(p.x * p.x + 1.0);

            // Antialiased sky mask (1.0 above horizon, 0.0 below horizon)
            float pxSize = 2.0 / u_resolution.y;
            float skyMask = smoothstep(-pxSize, pxSize, p.y - horizonY);
            bool isEarth = (p.y < horizonY - pxSize);

            // Default to black/space
            vec3 color = vec3(0.0);
            
            if (!isEarth) {
                vec3 skyRd = rd;
                if (p.y < horizonY + pxSize) {
                    skyRd = normalize(vec3(p.x, horizonY + pxSize + 0.5, -1.0));
                }
                vec2 hit = raySphere(ro, skyRd, ATMOSPHERE_RADIUS);

                if (hit.y > 0.0) {
                    float rayLen = hit.y; 

                    // Ray march (only if looking at sky)
                    vec3 totalRayleigh = vec3(0.0);
                    vec3 totalMie = vec3(0.0);
                    float opticalDepthR = 0.0;
                    float opticalDepthM = 0.0;

                    float stepSize = rayLen / float(STEPS);
                    vec3 currentPos = ro;

                    for (int i = 0; i < STEPS; i++) {
                        vec3 samplePos = currentPos + skyRd * (stepSize * 0.5);
                        float height = length(samplePos) - EARTH_RADIUS;
                        
                        if (height < 0.0) break; 

                        float hr = exp(-height / H_R) * stepSize;
                        float hm = exp(-height / H_M) * stepSize;

                        opticalDepthR += hr;
                        opticalDepthM += hm;

                        // Smooth Earth shadow on secondary ray toward the sun for realistic twilight
                        float bSun = dot(samplePos, sunDir);
                        float shadow = 1.0;
                        if (bSun < 0.0) {
                            float closestDist = sqrt(max(0.0, dot(samplePos, samplePos) - bSun * bSun));
                            shadow = smoothstep(EARTH_RADIUS - 0.0025, EARTH_RADIUS + 0.0025, closestDist);
                        }

                        if (shadow > 0.001) {
                            float sunRayLen = raySphere(samplePos, sunDir, ATMOSPHERE_RADIUS).y;
                            float sHeight = height; 
                            float sOpticalDepthR = exp(-sHeight / H_R) * sunRayLen;
                            float sOpticalDepthM = exp(-sHeight / H_M) * sunRayLen;

                            vec3 tau = RAYLEIGH_COEFF * (opticalDepthR + sOpticalDepthR) + MIE_COEFF * 1.1 * (opticalDepthM + sOpticalDepthM);
                            vec3 attenuation = exp(-tau) * shadow;

                            totalRayleigh += hr * attenuation;
                            totalMie += hm * attenuation;
                        }

                        currentPos += skyRd * stepSize;
                    }

                    // Phase functions
                    float mu = dot(skyRd, sunDir);
                    float phaseR = 3.0 / (16.0 * 3.14159) * (1.0 + mu * mu);
                    float phaseM = 3.0 / (8.0 * 3.14159) * ((1.0 - G * G) * (1.0 + mu * mu)) / ((2.0 + G * G) * pow(1.0 + G * G - 2.0 * G * mu, 1.5));

                    color = (totalRayleigh * phaseR * RAYLEIGH_COEFF + totalMie * phaseM * MIE_COEFF) * 80.0; 
                }
            }
            
            // Sun Disk, Bloom, and Horizon Glow — strictly clipped by the Earth horizon
            float sunHorizonY = -0.5 - tanDip * sqrt(u_sun_pos.x * u_sun_pos.x + 1.0);
            float sunY = u_sun_pos.y - 0.5;
            float sunElev = sunY - sunHorizonY;
            
            vec2 sunScreenPos = vec2(u_sun_pos.x, sunY); 
            float sunDist = length(p - sunScreenPos);

            // Crisp solar disk with subtle antialiased limb
            float sunRadius = 0.052;
            float sunCore = 1.0 - smoothstep(sunRadius - pxSize * 2.5, sunRadius + pxSize * 1.5, sunDist);

            // Fraction of solar disk above the horizon so direct bloom fades out as the sun sets
            float sunVisible = smoothstep(-sunRadius, sunRadius, sunElev);

            // Circular solar bloom around the visible disk
            float sunBloom = (exp(-sunDist * 26.0) * 0.32 + exp(-sunDist * 11.0) * 0.07) * sunVisible;
            
            // Anisotropic twilight glare along the horizon above the setting sun
            vec2 horizonGlowPos = vec2(u_sun_pos.x, max(sunY, sunHorizonY));
            vec2 horizonGlowDiff = p - horizonGlowPos;
            horizonGlowDiff.y *= 3.5; // Flatten vertically along the horizon
            float horizonGlowDist = length(horizonGlowDiff);
            
            float nearHorizon = 1.0 - smoothstep(0.0, 0.32, sunElev);
            float aboveDeepNight = smoothstep(-0.28, -0.02, sunElev);
            float horizonGlare = exp(-horizonGlowDist * 4.2) * 0.32 * nearHorizon * aboveDeepNight;
            
            // Calc sun extinction color along a ray clamped slightly above the grazing horizon
            // so the visible upper limb of a setting sun stays warmly lit until fully set
            float minExtY = -tanDip * sqrt(u_sun_pos.x * u_sun_pos.x + 1.0) + 0.032;
            vec3 extSunDir = normalize(vec3(u_sun_pos.x, max(u_sun_pos.y, minExtY), -1.0));
            float sunRayLenCamera = raySphere(ro, extSunDir, ATMOSPHERE_RADIUS).y;
            float odR = 0.0;
            float odM = 0.0;
            float dStep = sunRayLenCamera / 8.0;
            vec3 dPos = ro;
            for (int j = 0; j < 8; j++) {
                vec3 sp = dPos + extSunDir * (dStep * 0.5);
                float h = max(0.0, length(sp) - EARTH_RADIUS);
                odR += exp(-h / H_R) * dStep;
                odM += exp(-h / H_M) * dStep;
                dPos += extSunDir * dStep;
            }
            
            vec3 sunExtinction = exp(-(RAYLEIGH_COEFF * odR + MIE_COEFF * 1.1 * odM));
            vec3 sunColor = vec3(40.0) * sunExtinction;
            float horizonDim = mix(0.75, 1.0, smoothstep(-0.02, 0.25, sunElev));

            // Clip all sky, sun disk, bloom, and horizon glare cleanly at the horizon
            vec3 skyColor = (color + sunColor * ((sunCore + sunBloom) * horizonDim + horizonGlare)) * skyMask;

            // Tone mapping for sky
            vec3 finalSky = vec3(1.0) - exp(-skyColor * 3.0);

            // Composite evergreen forest silhouettes (R = foreground, G = distant treeline)
            vec4 treeSample = texture2D(u_trees, uv);
            float fgTree = treeSample.r;
            float bgTree = treeSample.g;

            vec3 silhouetteColor = vec3(0.008, 0.010, 0.014);
            vec3 result = mix(silhouetteColor, finalSky, skyMask);

            // Distant treeline: dark shadow with subtle atmospheric sky-haze tint
            vec3 bgTreeColor = mix(silhouetteColor, finalSky * 0.35, 0.28);
            result = mix(result, bgTreeColor, bgTree);

            // Foreground evergreens: mostly black shadow with a faint backlight edge when sun is right behind
            float needleEdge = fgTree * (1.0 - fgTree) * 4.0;
            float sunBacklight = exp(-sunDist * 6.0) * sunVisible * skyMask;
            vec3 fgTreeColor = silhouetteColor + finalSky * (0.04 + 0.22 * sunBacklight) * needleEdge;
            result = mix(result, fgTreeColor, fgTree);

            gl_FragColor = vec4(result, 1.0);
        }
    `;

    function compileShader(gl, source, type) {
        const shader = gl.createShader(type);
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
            console.error('Shader compile error:', gl.getShaderInfoLog(shader));
            gl.deleteShader(shader);
            return null;
        }
        return shader;
    }

    const vertexShader = compileShader(gl, vsSource, gl.VERTEX_SHADER);
    const fragmentShader = compileShader(gl, fsSource, gl.FRAGMENT_SHADER);

    if (!vertexShader || !fragmentShader) return;

    const program = gl.createProgram();
    gl.attachShader(program, vertexShader);
    gl.attachShader(program, fragmentShader);
    gl.linkProgram(program);

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        console.error('Program link error:', gl.getProgramInfoLog(program));
        return;
    }
    gl.useProgram(program);

    const positionBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
    const positions = [
        -1.0, -1.0, 1.0, -1.0, -1.0, 1.0,
        -1.0, 1.0, 1.0, -1.0, 1.0, 1.0,
    ];
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(positions), gl.STATIC_DRAW);

    const positionLocation = gl.getAttribLocation(program, 'position');
    gl.enableVertexAttribArray(positionLocation);
    gl.vertexAttribPointer(positionLocation, 2, gl.FLOAT, false, 0, 0);

    const resolutionLoc = gl.getUniformLocation(program, 'u_resolution');
    const timeLoc = gl.getUniformLocation(program, 'u_time');
    const sunPosLoc = gl.getUniformLocation(program, 'u_sun_pos');
    const treesLoc = gl.getUniformLocation(program, 'u_trees');

    // WebGL texture for procedural evergreen treeline silhouette (R = foreground, G = distant)
    const treeTexture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, treeTexture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.uniform1i(treesLoc, 0);

    const treeCanvas = document.createElement('canvas');
    const treeCtx = treeCanvas.getContext('2d');
    const layerCanvas = document.createElement('canvas');
    const layerCtx = layerCanvas.getContext('2d');

    const EARTH_RADIUS = 1.0;
    const RO_Y = 1.0001;
    const TAN_DIP = Math.sqrt(RO_Y * RO_Y - EARTH_RADIUS * EARTH_RADIUS) / EARTH_RADIUS;

    function horizonYWorld(px) {
        return -0.5 - TAN_DIP * Math.sqrt(px * px + 1.0);
    }

    function mulberry32(seed) {
        let a = seed >>> 0;
        return function () {
            a |= 0;
            a = (a + 0x6D2B79F5) | 0;
            let t = Math.imul(a ^ (a >>> 15), 1 | a);
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    }

    function hashSeed(input) {
        const str = String(input);
        let h = 2166136261 >>> 0; // FNV-1a 32-bit offset basis
        for (let i = 0; i < str.length; i++) {
            h ^= str.charCodeAt(i);
            h = Math.imul(h, 16777619);
        }
        // Final avalanche mix so adjacent seeds (e.g. "1" vs "2") diverge completely
        h ^= h >>> 16;
        h = Math.imul(h, 0x85ebca6b);
        h ^= h >>> 13;
        h = Math.imul(h, 0xc2b2ae35);
        h ^= h >>> 16;
        return h >>> 0;
    }

    const rawTreeSeed = canvas.dataset.treeSeed || window.location.pathname || 'default';
    const treeSeed = hashSeed(rawTreeSeed);
    const layoutRng = mulberry32(treeSeed);
    const forestLayout = {
        clearingCenter: (layoutRng() - 0.5) * 1.1,          // [-0.55, +0.55]
        clearingHalfWidth: 0.14 + layoutRng() * 0.10,       // [0.14, 0.24]
        macroPhase1: layoutRng() * Math.PI * 2,
        macroPhase2: layoutRng() * Math.PI * 2,
        macroPhase3: layoutRng() * Math.PI * 2,
        ridgePhase1: layoutRng() * Math.PI * 2,
        ridgePhase2: layoutRng() * Math.PI * 2,
        bushPhase1: layoutRng() * Math.PI * 2,
        bushPhase2: layoutRng() * Math.PI * 2,
        bgRightSeed: Math.floor(layoutRng() * 0xffffffff) >>> 0,
        bgLeftSeed: Math.floor(layoutRng() * 0xffffffff) >>> 0,
        fgRightSeed: Math.floor(layoutRng() * 0xffffffff) >>> 0,
        fgLeftSeed: Math.floor(layoutRng() * 0xffffffff) >>> 0,
    };

    function fillPoly(ctx, pts) {
        if (pts.length < 3) return;
        ctx.beginPath();
        ctx.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length; i++) {
            ctx.lineTo(pts[i][0], pts[i][1]);
        }
        ctx.closePath();
        ctx.fill();
    }

    function drawEvergreen(ctx, cx, baseY, height, width, lean, rng, dpr) {
        const topX = cx + lean * height;
        const topY = baseY - height;

        // Tapering trunk
        const trunkBaseHalf = Math.max(0.6 * dpr, width * 0.07);
        const trunkTopHalf = Math.max(0.25 * dpr, width * 0.012);
        fillPoly(ctx, [
            [cx - trunkBaseHalf, baseY + 6 * dpr],
            [cx + trunkBaseHalf, baseY + 6 * dpr],
            [topX + trunkTopHalf, topY + height * 0.05],
            [topX - trunkTopHalf, topY + height * 0.05],
        ]);

        // Pointed crown spire
        const spireH = height * (0.12 + rng() * 0.05);
        const spireW = width * (0.09 + rng() * 0.04);
        const spireBaseX = cx + lean * (height - spireH);
        fillPoly(ctx, [
            [topX, topY],
            [spireBaseX + spireW, topY + spireH],
            [spireBaseX, topY + spireH * 0.85],
            [spireBaseX - spireW, topY + spireH],
        ]);

        // Species variation: slender spruce vs broader shaggy fir
        const isNarrow = rng() < 0.55;
        const tiers = Math.floor((isNarrow ? 11 : 9) + Math.min(11, (height / dpr) * 0.09));
        const power = isNarrow ? (0.76 + rng() * 0.16) : (0.58 + rng() * 0.16);

        // Draw left and right boughs independently for natural asymmetry
        for (const side of [-1, 1]) {
            let t = 0.07 + rng() * 0.04;
            for (let i = 0; i < tiers; i++) {
                if (t > 0.94) break;
                const progress = t;
                const tx = cx + lean * height * (1.0 - progress);
                const ty = topY + progress * height;

                let env = Math.pow(progress, power);
                if (progress > 0.85) {
                    env *= 1.0 - (progress - 0.85) * 1.1;
                }
                const jitter = 0.65 + rng() * 0.55;
                const branchLen = Math.max(0.5 * dpr, width * 0.5 * env * jitter);

                const droop = branchLen * (-0.10 + progress * 0.44 + (rng() - 0.5) * 0.16);
                const boughThick = Math.max(0.9 * dpr, (height / tiers) * (0.78 + rng() * 0.48));

                const tipX = tx + side * branchLen;
                const tipY = ty + droop;

                const mid1X = tx + side * branchLen * 0.42;
                const mid1Y = ty + droop * 0.32 - boughThick * (0.26 + rng() * 0.24);
                const tuft1X = tx + side * branchLen * 0.68;
                const tuft1Y = ty + droop * 0.58 - boughThick * (0.16 + rng() * 0.26);

                const subTipX = tx + side * branchLen * (0.82 + rng() * 0.14);
                const subTipY = tipY + boughThick * (0.30 + rng() * 0.22);

                const low1X = tx + side * branchLen * 0.70;
                const low1Y = ty + droop * 0.82 + boughThick * (0.35 + rng() * 0.25);
                const low2X = tx + side * branchLen * 0.35;
                const low2Y = ty + droop * 0.48 + boughThick * (0.55 + rng() * 0.25);

                fillPoly(ctx, [
                    [tx - side * 0.8 * dpr, ty - boughThick * 0.24],
                    [mid1X, mid1Y],
                    [tuft1X, tuft1Y],
                    [tipX, tipY],
                    [subTipX, subTipY],
                    [low1X, low1Y],
                    [low2X, low2Y],
                    [tx - side * 0.8 * dpr, ty + boughThick * 0.74],
                ]);

                t += (0.87 / tiers) * (0.76 + rng() * 0.48);
            }
        }
    }

    function forestProfile(px) {
        // Seeded scenic clearing so the clipped horizon stays clearly visible on every page
        const clearingDist = Math.abs(px - forestLayout.clearingCenter);
        const clearingMask = Math.max(0, Math.min(1, (clearingDist - forestLayout.clearingHalfWidth) / 0.34));

        const macro =
            0.52 +
            0.30 * Math.sin(px * 1.15 + forestLayout.macroPhase1) +
            0.22 * Math.cos(px * 2.15 + forestLayout.macroPhase2) +
            0.14 * Math.sin(px * 3.8 + forestLayout.macroPhase3);

        return clearingMask * Math.max(0.15, Math.min(1.15, macro));
    }

    function updateTreeTexture(width, height, dpr) {
        if (width <= 0 || height <= 0) return;

        treeCanvas.width = width;
        treeCanvas.height = height;
        layerCanvas.width = width;
        layerCanvas.height = height;

        const aspect = width / height;
        const pxPerUnit = height * 0.5;
        const maxPx = aspect + 0.7;
        const ridgeSteps = 140;

        // Clear composite texture to opaque black
        treeCtx.globalCompositeOperation = 'source-over';
        treeCtx.fillStyle = '#000000';
        treeCtx.fillRect(0, 0, width, height);

        function populateTrees(ctx, dir, seedBase, isFg) {
            const rng = mulberry32(seedBase);
            const startOffset = forestLayout.clearingHalfWidth + (isFg ? 0.08 : 0.04);
            let px = forestLayout.clearingCenter + dir * startOffset;

            while (dir > 0 ? px < maxPx : px > -maxPx) {
                const prof = forestProfile(px);
                const spacing = isFg
                    ? (0.055 + rng() * 0.105) * (prof < 0.3 ? 1.45 : 1.0)
                    : (0.05 + rng() * 0.075);

                if (prof > 0.08 || (!isFg && prof > 0.04 && rng() < 0.35)) {
                    const rType = rng();
                    let hScale;
                    if (isFg) {
                        if (rType < 0.18) {
                            hScale = 0.42 + prof * 0.42 + rng() * 0.16;
                        } else if (rType < 0.65) {
                            hScale = 0.20 + prof * 0.32 + rng() * 0.16;
                        } else {
                            hScale = 0.13 + prof * 0.18 + rng() * 0.10;
                        }
                        if (Math.abs(px - forestLayout.clearingCenter) < forestLayout.clearingHalfWidth + 0.25) {
                            hScale *= 0.85;
                        }
                    } else {
                        hScale = 0.10 + prof * 0.24 + rng() * 0.14;
                    }

                    const treeH = hScale * pxPerUnit;
                    const widthRatio = rType < 0.18
                        ? (0.26 + rng() * 0.13)
                        : (0.33 + rng() * 0.22);
                    const treeW = treeH * widthRatio;
                    const lean = (rng() - 0.5) * 0.075;

                    const cx = width * 0.5 + px * pxPerUnit;
                    const baseY = (1.0 - horizonYWorld(px)) * pxPerUnit + (isFg ? 4 : 2) * dpr;

                    drawEvergreen(ctx, cx, baseY, treeH, treeW, lean, rng, dpr);
                }
                px += dir * spacing;
            }
        }

        // Pass 1: Distant treeline & subtle ridge into Green channel
        layerCtx.clearRect(0, 0, width, height);
        layerCtx.fillStyle = '#00ff00';
        const ridgePts = [];
        for (let i = 0; i <= ridgeSteps; i++) {
            const px = -maxPx + (2 * maxPx * i) / ridgeSteps;
            const clearingDist = Math.abs(px - forestLayout.clearingCenter);
            const ridgeLift = Math.max(0, Math.min(1, (clearingDist - (forestLayout.clearingHalfWidth + 0.06)) / 0.45)) *
                (0.028 + 0.024 * Math.sin(px * 1.7 + forestLayout.ridgePhase1) + 0.015 * Math.cos(px * 3.4 + forestLayout.ridgePhase2));
            const wy = horizonYWorld(px) + ridgeLift;
            ridgePts.push([width * 0.5 + px * pxPerUnit, (1.0 - wy) * pxPerUnit]);
        }
        ridgePts.push([width + 20, height + 20]);
        ridgePts.push([-20, height + 20]);
        fillPoly(layerCtx, ridgePts);
        populateTrees(layerCtx, 1, forestLayout.bgRightSeed, false);
        populateTrees(layerCtx, -1, forestLayout.bgLeftSeed, false);

        treeCtx.globalCompositeOperation = 'lighter';
        treeCtx.drawImage(layerCanvas, 0, 0);

        // Pass 2: Foreground evergreens & forest-floor undergrowth into Red channel
        layerCtx.clearRect(0, 0, width, height);
        layerCtx.fillStyle = '#ff0000';
        const groundPts = [];
        for (let i = 0; i <= ridgeSteps; i++) {
            const px = -maxPx + (2 * maxPx * i) / ridgeSteps;
            const prof = forestProfile(px);
            const bush = prof > 0.12
                ? prof * (0.022 + 0.012 * Math.sin(px * 9.5 + forestLayout.bushPhase1) + 0.008 * Math.cos(px * 17.3 + forestLayout.bushPhase2))
                : -0.004;
            const wy = horizonYWorld(px) + bush;
            groundPts.push([width * 0.5 + px * pxPerUnit, (1.0 - wy) * pxPerUnit]);
        }
        groundPts.push([width + 20, height + 20]);
        groundPts.push([-20, height + 20]);
        fillPoly(layerCtx, groundPts);
        populateTrees(layerCtx, 1, forestLayout.fgRightSeed, true);
        populateTrees(layerCtx, -1, forestLayout.fgLeftSeed, true);

        treeCtx.globalCompositeOperation = 'lighter';
        treeCtx.drawImage(layerCanvas, 0, 0);

        // Upload composite treeline texture to WebGL
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, treeTexture);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, treeCanvas);
    }

    let startTime = Date.now();

    // Get sun config from data attributes (Target Position)
    let targetSunX = parseFloat(canvas.dataset.sunX || "0.0");
    let targetSunY = parseFloat(canvas.dataset.sunY || "0.05");

    console.log("Sun Animation Debug:");
    console.log("Target Sun:", targetSunX, targetSunY);

    // Current Sun Position (starts at target by default)
    let currentSunX = targetSunX;
    let currentSunY = targetSunY;

    // Try to load previous position from sessionStorage
    try {
        const stored = sessionStorage.getItem('tales_sun_pos');
        if (stored) {
            const parts = stored.split(',');
            if (parts.length === 2) {
                currentSunX = parseFloat(parts[0]);
                currentSunY = parseFloat(parts[1]);
                console.log("Animation start pos loaded:", currentSunX, currentSunY);
            }
        }
    } catch (e) {
        console.warn("Error reading sessionStorage:", e);
    }

    // Save current position on unload
    function saveState() {
        sessionStorage.setItem('tales_sun_pos', `${currentSunX},${currentSunY}`);
    }
    window.addEventListener('beforeunload', saveState);
    if (document.visibilityState === 'hidden') saveState();

    // Interaction Logic (Touch & Mouse)
    let isDragging = false;

    function handleInput(x, y) {
        const rect = canvas.getBoundingClientRect();
        const u = (x - rect.left) / rect.width;
        const v = (y - rect.top) / rect.height;

        // Convert to Normalized Device Coordinates (-1 to 1)
        // Y is flipped (Canvas 0 at top, GL 0 at bottom)
        const ndcX = u * 2.0 - 1.0;
        const ndcY = (1.0 - v) * 2.0 - 1.0;

        // Account for Aspect Ratio on X
        const aspect = canvas.width / canvas.height;

        // Shader Expectation:
        // sunScreenPos = vec2(u_sun_pos.x, u_sun_pos.y - 0.5);
        // p.x *= aspect;

        // So targetX should be ndcX * aspect
        // targetY - 0.5 = ndcY  => targetY = ndcY + 0.5

        targetSunX = ndcX * aspect;
        targetSunY = ndcY + 0.5;

        // Instant update while dragging for responsiveness
        currentSunX = targetSunX;
        currentSunY = targetSunY;
    }

    function onMouseDown(e) {
        // Ignore clicks on links or buttons
        if (e.target.tagName === 'A' || e.target.closest('a') || e.target.tagName === 'BUTTON') return;

        isDragging = true;
        handleInput(e.clientX, e.clientY);
        canvas.style.cursor = 'grabbing';
    }

    function onMouseMove(e) {
        if (!isDragging) return;
        handleInput(e.clientX, e.clientY);
    }

    function onMouseUp() {
        if (isDragging) { } // Removed console.log
        isDragging = false;
        canvas.style.cursor = 'default';
    }

    function onTouchStart(e) {
        // Ignore touches on links
        if (e.target.tagName === 'A' || e.target.closest('a') || e.target.tagName === 'BUTTON') return;

        const touch = e.touches[0];
        isDragging = true;
        handleInput(touch.clientX, touch.clientY);

        // Prevent default to stop scrolling while dragging sun
        // But only if we successfully started dragging (not on a link)
        if (e.cancelable) e.preventDefault();
    }

    function onTouchMove(e) {
        if (!isDragging) return;
        const touch = e.touches[0];
        handleInput(touch.clientX, touch.clientY);
        if (e.cancelable) e.preventDefault();
    }

    function onTouchEnd() {
        isDragging = false;
    }

    // Attach listeners to the parent header to capture events bubbling up
    // even if they hit the text content above the canvas
    const headerElement = canvas.parentElement;

    if (headerElement) {
        // Mouse
        headerElement.addEventListener('mousedown', onMouseDown);
        window.addEventListener('mousemove', onMouseMove);
        window.addEventListener('mouseup', onMouseUp);

        // Touch - Use non-passive to allow preventDefault
        headerElement.addEventListener('touchstart', onTouchStart, { passive: false });
        window.addEventListener('touchmove', onTouchMove, { passive: false });
        window.addEventListener('touchend', onTouchEnd);
    } else {
        console.warn("Header element not found for interaction binding");
    }


    function resize() {
        const header = canvas.closest('header');
        const cssWidth = canvas.offsetWidth;
        const cssHeight = header ? header.offsetHeight : 300;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);

        const width = Math.max(1, Math.round(cssWidth * dpr));
        const height = Math.max(1, Math.round(cssHeight * dpr));

        canvas.style.height = cssHeight + 'px';
        canvas.width = width;
        canvas.height = height;
        gl.viewport(0, 0, width, height);

        updateTreeTexture(width, height, dpr);
    }
    window.addEventListener('resize', resize);
    resize();

    // Text interference calculation
    // We want to know if the sun is behind text to darken the text shadow
    function updateTextShadow() {
        const header = canvas.parentElement;
        if (!header) return;

        const title = header.querySelector('h1');
        const intro = header.querySelector('.intro-text');

        // Sun Screen Position (CSS Pixels relative to canvas top-left)
        // Inverse of handleInput logic
        const canvasRect = canvas.getBoundingClientRect();
        const aspect = canvas.width / canvas.height;
        const ndcX = currentSunX / aspect;
        const ndcY = currentSunY - 0.5;

        // ndcX = u * 2 - 1  => u = (ndcX + 1) / 2
        // ndcY = (1 - v) * 2 - 1 => v = 1 - (ndcY + 1) / 2

        const u = (ndcX + 1.0) * 0.5;
        const v = 1.0 - (ndcY + 1.0) * 0.5;

        const sunPxX = u * canvasRect.width;
        const sunPxY = v * canvasRect.height;

        let minDist = 10000.0;

        // Helper to get distance to rect
        function distToRect(rect, x, y) {
            const sunGlobalX = canvasRect.left + x;
            const sunGlobalY = canvasRect.top + y;

            // Find closest point in rect to sun
            const clampedX = Math.max(rect.left, Math.min(sunGlobalX, rect.right));
            const clampedY = Math.max(rect.top, Math.min(sunGlobalY, rect.bottom));

            const dx = sunGlobalX - clampedX;
            const dy = sunGlobalY - clampedY;
            return Math.sqrt(dx * dx + dy * dy);
        }

        if (title) minDist = Math.min(minDist, distToRect(title.getBoundingClientRect(), sunPxX, sunPxY));
        if (intro) minDist = Math.min(minDist, distToRect(intro.getBoundingClientRect(), sunPxX, sunPxY));

        // Normalize: 0px = 1.0 (full shadow), 250px = 0.0 (no extra shadow)
        const threshold = 250.0;
        const prox = Math.max(0.0, 1.0 - minDist / threshold);

        header.style.setProperty('--sun-prox', prox.toFixed(3));
    }

    function render() {
        const time = (Date.now() - startTime) / 1000;

        // Lerp towards target (if not dragging)
        if (!isDragging) {
            const lerpSpeed = 0.02;
            currentSunX += (targetSunX - currentSunX) * lerpSpeed;
            currentSunY += (targetSunY - currentSunY) * lerpSpeed;
        }

        gl.uniform1f(timeLoc, time);
        gl.uniform2f(resolutionLoc, canvas.width, canvas.height);
        gl.uniform2f(sunPosLoc, currentSunX, currentSunY);

        gl.drawArrays(gl.TRIANGLES, 0, 6);

        // Update text shadow every frame
        updateTextShadow();

        requestAnimationFrame(render);
    }
    requestAnimationFrame(render);

})();
