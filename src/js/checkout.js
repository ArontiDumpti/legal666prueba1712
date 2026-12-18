import { drawIcons, icon } from './icons';
import { apiBase, readSession, writeSession } from './store';

const PLAN_CATALOG = {
    pro: {
        id: 'pro',
        label: 'Pro',
        title: 'Plan Pro',
        description: 'OCR automático, búsqueda inteligente, asistente IA, hasta 10 cuentas y 100 GB.',
        monthlyUsd: 50,
        annualUsd: 480,
        features: [
            'OCR y procesamiento automático de PDFs',
            'Búsqueda inteligente y asistente IA con citas',
            'Usuarios, roles y registro de auditoría',
            'Hasta 10 cuentas de equipo y 100 GB',
        ],
    },
    enterprise: {
        id: 'enterprise',
        label: 'Enterprise',
        title: 'Plan Enterprise',
        description: 'Cuentas ilimitadas, almacenamiento ilimitado, personalización regional y soporte prioritario.',
        monthlyUsd: 350,
        annualUsd: 3360,
        features: [
            'Todo lo incluido en Pro sin límites',
            'Cuentas de equipo y almacenamiento ilimitados',
            'Múltiples espacios institucionales',
            'Personalización regional y onboarding prioritario',
        ],
    },
};

function formatUsd(amount) {
    return `$${Number(amount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function detectCardBrand(digits) {
    if (/^4/.test(digits)) return 'Visa';
    if (/^(5[1-5]|2[2-7])/.test(digits)) return 'Mastercard';
    if (/^3[47]/.test(digits)) return 'American Express';
    if (/^3(?:0[0-5]|[68])/.test(digits)) return 'Diners Club';
    return digits.length ? 'Tarjeta' : 'Visa · Mastercard · Amex';
}

function luhnCheck(digits) {
    if (!/^\d{13,19}$/.test(digits)) return false;
    let sum = 0;
    let shouldDouble = false;
    for (let i = digits.length - 1; i >= 0; i -= 1) {
        let d = Number.parseInt(digits[i], 10);
        if (shouldDouble) {
            d *= 2;
            if (d > 9) d -= 9;
        }
        sum += d;
        shouldDouble = !shouldDouble;
    }
    return sum % 10 === 0;
}

function isValidExpiry(raw) {
    const match = /^(\d{2})\/(\d{2})$/.exec(raw.trim());
    if (!match) return false;
    const month = Number.parseInt(match[1], 10);
    const year = 2000 + Number.parseInt(match[2], 10);
    if (month < 1 || month > 12) return false;
    const now = new Date();
    const currentYear = now.getFullYear();
    const currentMonth = now.getMonth() + 1;
    return year > currentYear || (year === currentYear && month >= currentMonth);
}

function formatCardNumberInput(raw) {
    const digits = raw.replace(/\D/g, '').slice(0, 16);
    return digits.replace(/(\d{4})(?=\d)/g, '$1 ');
}

function formatExpiryInput(raw) {
    const digits = raw.replace(/\D/g, '').slice(0, 4);
    if (digits.length <= 2) return digits;
    return `${digits.slice(0, 2)}/${digits.slice(2)}`;
}

export function bindCheckout({ onActivated }) {
    const dialog = document.querySelector('#checkout-modal');
    if (!dialog) return;

    const form = dialog.querySelector('[data-checkout-form]');
    const bodyEl = dialog.querySelector('[data-checkout-body]');
    const receiptEl = dialog.querySelector('[data-checkout-receipt]');
    const errorEl = dialog.querySelector('[data-checkout-error]');
    const submitBtn = dialog.querySelector('[data-checkout-submit]');
    const accountSection = dialog.querySelector('[data-checkout-account-section]');
    const existingBanner = dialog.querySelector('[data-checkout-existing-banner]');
    const existingCopy = dialog.querySelector('[data-checkout-existing-copy]');
    const cardNumberInput = dialog.querySelector('[data-checkout-card-number]');
    const cardExpiryInput = dialog.querySelector('[data-checkout-card-expiry]');
    const cardCvcInput = dialog.querySelector('[data-checkout-card-cvc]');
    const cardBrandEl = dialog.querySelector('[data-checkout-card-brand]');

    const state = {
        plan: 'pro',
        billingCycle: 'monthly',
        paymentMethod: 'card',
        pendingActivation: null,
    };

    function showError(message) {
        if (!errorEl) return;
        errorEl.textContent = message;
        errorEl.hidden = !message;
    }

    function syncSummary() {
        const plan = PLAN_CATALOG[state.plan] || PLAN_CATALOG.pro;
        const isAnnual = state.billingCycle === 'annual';
        const regularAnnual = plan.monthlyUsd * 12;
        const total = isAnnual ? plan.annualUsd : plan.monthlyUsd;
        const savings = regularAnnual - plan.annualUsd;

        if (form) {
            form.elements.plan.value = plan.id;
            form.elements.billingCycle.value = state.billingCycle;
            form.elements.paymentMethod.value = state.paymentMethod;
        }

        const titleEl = dialog.querySelector('[data-checkout-plan-title]');
        const descEl = dialog.querySelector('[data-checkout-plan-desc]');
        const lineLabelEl = dialog.querySelector('[data-checkout-line-label]');
        const subtotalEl = dialog.querySelector('[data-checkout-subtotal]');
        const savingsRowEl = dialog.querySelector('[data-checkout-savings-row]');
        const savingsEl = dialog.querySelector('[data-checkout-savings]');
        const totalEl = dialog.querySelector('[data-checkout-total]');
        const renewEl = dialog.querySelector('[data-checkout-renew-note]');
        const featuresEl = dialog.querySelector('[data-checkout-features]');

        if (titleEl) titleEl.textContent = plan.title;
        if (descEl) descEl.textContent = plan.description;
        if (lineLabelEl) lineLabelEl.textContent = isAnnual ? `${plan.title} (12 meses)` : `${plan.title} (mensual)`;
        if (subtotalEl) subtotalEl.textContent = formatUsd(isAnnual ? regularAnnual : plan.monthlyUsd);
        if (savingsRowEl) savingsRowEl.hidden = !isAnnual;
        if (savingsEl) savingsEl.textContent = `−${formatUsd(savings)}`;
        if (totalEl) totalEl.textContent = formatUsd(total);
        if (renewEl) {
            renewEl.textContent = isAnnual
                ? 'Facturación anual con 20% de descuento. Cancela cuando quieras.'
                : 'Renovación mensual automática. Cancela cuando quieras.';
        }

        if (featuresEl) {
            featuresEl.replaceChildren();
            for (const feat of plan.features) {
                const li = document.createElement('li');
                const iconSpan = document.createElement('span');
                iconSpan.innerHTML = icon('check');
                const textSpan = document.createElement('span');
                textSpan.textContent = feat;
                li.append(iconSpan, textSpan);
                featuresEl.append(li);
            }
        }

        dialog.querySelectorAll('[data-checkout-plan-pick]').forEach((btn) => {
            btn.classList.toggle('is-active', btn.dataset.checkoutPlanPick === plan.id);
        });
        dialog.querySelectorAll('[data-checkout-cycle]').forEach((btn) => {
            btn.classList.toggle('is-active', btn.dataset.checkoutCycle === state.billingCycle);
        });
        dialog.querySelectorAll('[data-checkout-method]').forEach((btn) => {
            const active = btn.dataset.checkoutMethod === state.paymentMethod;
            btn.classList.toggle('is-active', active);
            btn.setAttribute('aria-selected', active ? 'true' : 'false');
        });
        dialog.querySelectorAll('[data-checkout-panel]').forEach((panel) => {
            panel.hidden = panel.dataset.checkoutPanel !== state.paymentMethod;
        });

        if (submitBtn) {
            submitBtn.textContent =
                state.paymentMethod === 'transfer'
                    ? `Confirmar orden (${formatUsd(total)} USD) y activar ${plan.label}`
                    : `Pagar ${formatUsd(total)} USD y activar ${plan.label}`;
        }
    }

    function openCheckout(planKey) {
        state.plan = planKey === 'enterprise' ? 'enterprise' : 'pro';
        state.billingCycle = 'monthly';
        state.paymentMethod = 'card';
        state.pendingActivation = null;

        if (form) form.reset();
        showError('');
        if (bodyEl) bodyEl.hidden = false;
        if (receiptEl) receiptEl.hidden = true;
        if (cardBrandEl) cardBrandEl.textContent = 'Visa · Mastercard · Amex';

        const existingSession = readSession();
        const isLoggedIn = Boolean(existingSession?.accessToken && existingSession?.user);
        if (accountSection) accountSection.hidden = isLoggedIn;
        if (existingBanner) existingBanner.hidden = !isLoggedIn;
        if (existingCopy && isLoggedIn) {
            const orgName = existingSession.organization?.name || 'Tu organización';
            const userEmail = existingSession.user?.email || '';
            existingCopy.textContent = `${orgName}${userEmail ? ` · ${userEmail}` : ''}`;
        }

        syncSummary();
        drawIcons(dialog);
        if (!dialog.open) dialog.showModal();
    }

    document.addEventListener('click', (event) => {
        const trigger = event.target.closest('[data-open-checkout]');
        if (trigger) {
            openCheckout(trigger.dataset.openCheckout);
            return;
        }
        const planPick = event.target.closest('[data-checkout-plan-pick]');
        if (planPick && dialog.contains(planPick)) {
            state.plan = planPick.dataset.checkoutPlanPick === 'enterprise' ? 'enterprise' : 'pro';
            showError('');
            syncSummary();
            return;
        }
        const cyclePick = event.target.closest('[data-checkout-cycle]');
        if (cyclePick && dialog.contains(cyclePick)) {
            state.billingCycle = cyclePick.dataset.checkoutCycle === 'annual' ? 'annual' : 'monthly';
            showError('');
            syncSummary();
            return;
        }
        const methodPick = event.target.closest('[data-checkout-method]');
        if (methodPick && dialog.contains(methodPick)) {
            state.paymentMethod = methodPick.dataset.checkoutMethod || 'card';
            showError('');
            syncSummary();
            return;
        }
        if (event.target.closest('[data-checkout-enter]')) {
            dialog.close();
            if (state.pendingActivation && typeof onActivated === 'function') {
                onActivated(state.pendingActivation);
            }
        }
    });

    cardNumberInput?.addEventListener('input', () => {
        cardNumberInput.value = formatCardNumberInput(cardNumberInput.value);
        const digits = cardNumberInput.value.replace(/\D/g, '');
        if (cardBrandEl) cardBrandEl.textContent = detectCardBrand(digits);
    });

    cardExpiryInput?.addEventListener('input', () => {
        cardExpiryInput.value = formatExpiryInput(cardExpiryInput.value);
    });

    cardCvcInput?.addEventListener('input', () => {
        cardCvcInput.value = cardCvcInput.value.replace(/\D/g, '').slice(0, 4);
    });

    form?.addEventListener('submit', async (event) => {
        event.preventDefault();
        showError('');

        const existingSession = readSession();
        const isLoggedIn = Boolean(existingSession?.accessToken && existingSession?.user);
        const raw = Object.fromEntries(new FormData(form));

        if (!isLoggedIn) {
            const orgName = String(raw.organization || '').trim();
            const name = String(raw.name || '').trim();
            const email = String(raw.email || '').trim();
            const password = String(raw.password || '');
            if (orgName.length < 2) return showError('Ingresa el nombre de tu estudio u organización.');
            if (name.length < 2) return showError('Ingresa tu nombre completo.');
            if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return showError('Ingresa un correo electrónico válido.');
            if (password.length < 12) return showError('La contraseña debe tener al menos 12 caracteres.');
        }

        let cardBrand = '';
        let cardLast4 = '';
        let cardHolder = '';
        let payerPhone = '';

        if (state.paymentMethod === 'card') {
            const digits = String(raw.cardNumber || '').replace(/\D/g, '');
            const expiry = String(raw.cardExpiry || '').trim();
            const cvc = String(raw.cardCvc || '').replace(/\D/g, '');
            cardHolder = String(raw.cardHolder || '').trim();

            if (!luhnCheck(digits)) return showError('El número de tarjeta no es válido. Verifica los dígitos.');
            if (!isValidExpiry(expiry)) return showError('Ingresa una fecha de vencimiento válida (MM/AA).');
            if (cvc.length < 3 || cvc.length > 4) return showError('Ingresa un código CVC de 3 o 4 dígitos.');
            if (cardHolder.length < 3) return showError('Ingresa el nombre del titular de la tarjeta.');

            cardBrand = detectCardBrand(digits);
            cardLast4 = digits.slice(-4);
        } else if (state.paymentMethod === 'yape') {
            payerPhone = String(raw.payerPhone || '').trim();
            const yapeCode = String(raw.yapeCode || '').replace(/\D/g, '');
            if (payerPhone.replace(/\D/g, '').length < 9) return showError('Ingresa un número de celular válido de 9 dígitos.');
            if (yapeCode.length !== 6) return showError('Ingresa el código de aprobación de 6 dígitos de Yape o Plin.');
        }

        // Security: never send full PAN or CVC to server — only tokenized brand + last 4 digits
        const payload = {
            plan: state.plan,
            billingCycle: state.billingCycle,
            paymentMethod: state.paymentMethod,
            cardBrand,
            cardLast4,
            cardHolder,
            payerPhone,
            taxId: String(raw.taxId || '').trim(),
        };

        if (!isLoggedIn) {
            payload.organization = String(raw.organization || '').trim();
            payload.name = String(raw.name || '').trim();
            payload.email = String(raw.email || '').trim();
            payload.password = String(raw.password || '');
        }

        const headers = {
            Accept: 'application/json',
            'Content-Type': 'application/json',
        };
        if (isLoggedIn && existingSession?.accessToken) {
            headers.Authorization = `Bearer ${existingSession.accessToken}`;
        }

        const originalLabel = submitBtn?.textContent || '';
        if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.textContent = 'Procesando pago seguro…';
        }

        try {
            const response = await fetch(`${apiBase}/billing/checkout`, {
                method: 'POST',
                headers,
                body: JSON.stringify(payload),
            });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) {
                throw new Error(data.message || 'No se pudo completar el pago. Inténtalo nuevamente.');
            }

            if (data.mode === 'stripe' && typeof data.checkoutUrl === 'string') {
                try {
                    const parsedUrl = new URL(data.checkoutUrl);
                    if (parsedUrl.protocol === 'https:' && parsedUrl.hostname.endsWith('.stripe.com')) {
                        window.location.assign(parsedUrl.toString());
                        return;
                    }
                } catch {
                    // Fall through to error if malformed URL
                }
                throw new Error('URL de pago de Stripe no válida.');
            }

            const accessToken = data.accessToken || existingSession?.accessToken || '';
            const user = { ...data.user, home: data.home || '/dashboard' };
            const organization = data.organization;
            if (accessToken && user) {
                writeSession({ accessToken, user, organization });
            }
            state.pendingActivation = { accessToken, user, organization };

            // Populate receipt safely with textContent
            const r = data.receipt || {};
            const setText = (selector, value) => {
                const node = dialog.querySelector(selector);
                if (node) node.textContent = value;
            };
            setText('[data-checkout-receipt-title]', `Plan ${r.planLabel || PLAN_CATALOG[state.plan].label} activado`);
            setText(
                '[data-checkout-receipt-copy]',
                data.upgraded
                    ? `Tu espacio "${organization?.name || ''}" fue actualizado correctamente.`
                    : `Creamos tu espacio "${organization?.name || ''}" con acceso inmediato a todas las herramientas.`,
            );
            setText('[data-checkout-receipt-ref]', r.transactionRef || '—');
            setText(
                '[data-checkout-receipt-plan]',
                `${r.planLabel || state.plan} (${r.billingCycle === 'annual' ? 'Anual' : 'Mensual'})`,
            );
            setText('[data-checkout-receipt-amount]', `${formatUsd(r.amountUsd || 0)} USD`);
            setText('[data-checkout-receipt-method]', r.paymentSummary || '—');
            setText(
                '[data-checkout-receipt-next]',
                r.nextBillingDate ? new Date(r.nextBillingDate).toLocaleDateString('es-PE', { day: '2-digit', month: 'short', year: 'numeric' }) : '—',
            );

            if (bodyEl) bodyEl.hidden = true;
            if (receiptEl) receiptEl.hidden = false;
            drawIcons(receiptEl);
        } catch (err) {
            showError(err?.message || 'No se pudo procesar el pago.');
        } finally {
            if (submitBtn) {
                submitBtn.disabled = false;
                submitBtn.textContent = originalLabel;
            }
        }
    });
}
