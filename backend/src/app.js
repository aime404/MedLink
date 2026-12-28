const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const env = require('./config/env');
const { verifyConnection } = require('./config/db');
const { apiRateLimiter } = require('./middleware/rateLimit.middleware');
const { notFoundHandler, errorHandler } = require('./middleware/error.middleware');
const authRoutes = require('./routes/auth.routes');
const adminRoutes = require('./routes/admin.routes');
const patientsRoutes = require('./routes/patients.routes');
const visitsRoutes = require('./routes/visits.routes');
const consultationsRoutes = require('./routes/consultations.routes');
const pharmacyRoutes = require('./routes/pharmacy.routes');
const diagnosticsRoutes = require('./routes/diagnostics.routes');
const appointmentsRoutes = require('./routes/appointments.routes');
const billingRoutes = require('./routes/billing.routes');
const financeRoutes = require('./routes/finance.routes');
const hospitalOpsRoutes = require('./routes/hospitalOps.routes');
const facilityConfigRoutes = require('./routes/facilityConfig.routes');
const hrPayrollRoutes = require('./routes/hrPayroll.routes');
const procurementRoutes = require('./routes/procurement.routes');
const stage5cDashboardsRoutes = require('./routes/stage5cDashboards.routes');
const stage5dWorkforceRoutes = require('./routes/stage5dWorkforce.routes');
const stage5eHospitalOpsRoutes = require('./routes/stage5eHospitalOps.routes');
const stage5fNotificationsRoutes = require('./routes/stage5fNotifications.routes');
const patientPortalRoutes = require('./routes/patientPortal.routes');
const ipsRoutes = require('./routes/ips.routes');
const clinicalAlertsRoutes = require('./routes/clinicalAlerts.routes');
const recordCorrectionsRoutes = require('./routes/recordCorrections.routes');
const googleCalendarRoutes = require('./routes/googleCalendar.routes');
const virtualConsultationsRoutes = require('./routes/virtualConsultations.routes');
const patientDocumentsRoutes = require('./routes/patientDocuments.routes');
const rpmRoutes = require('./routes/rpm.routes');
const requestsRequisitionsRoutes = require('./routes/requestsRequisitions.routes');
const hmisRoutes = require('./routes/hmis.routes');
const bloodBankRoutes = require('./routes/bloodBank.routes');
const feedbackRoutes = require('./routes/feedback.routes');

const app = express();

// Only trust reverse proxy headers when explicitly configured for a known deployment proxy.
if (env.trustProxy !== false) {
  app.set('trust proxy', env.trustProxy);
}

app.use(helmet());
app.use(
  cors({
    origin: env.frontendOrigin,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-RPM-Device-Token'],
  })
);
app.use('/api/documents', express.json({ limit: '8mb' }), patientDocumentsRoutes);
app.use(express.json({ limit: '1mb' }));
app.use('/api', apiRateLimiter);

// Minimal health endpoint — does not expose database internals, versions, or error details.
app.get('/api/health', async (req, res) => {
  try {
    await verifyConnection();
    return res.status(200).json({ status: 'ok' });
  } catch (err) {
    console.error('[MEDLINK Health] Database connectivity check failed:', err.code || err.message);
    return res.status(503).json({ status: 'unavailable' });
  }
});

app.use('/api/auth', authRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/patients', patientsRoutes);
app.use('/api/appointments', appointmentsRoutes);
app.use('/api/visits', visitsRoutes);
app.use('/api/clinical', consultationsRoutes);
app.use('/api/pharmacy', pharmacyRoutes);
app.use('/api/diagnostics', diagnosticsRoutes);
app.use('/api/billing', billingRoutes);
app.use('/api/finance', financeRoutes);
app.use('/api/operations', hospitalOpsRoutes);
app.use('/api/hospital-ops', hospitalOpsRoutes);
app.use('/api/facility', facilityConfigRoutes);
app.use('/api/hr', hrPayrollRoutes);
app.use('/api/procurement', procurementRoutes);
app.use('/api/stage5c', stage5cDashboardsRoutes);
app.use('/api/stage5d', stage5dWorkforceRoutes);
app.use('/api/stage5e', stage5eHospitalOpsRoutes);
app.use('/api/stage5f', stage5fNotificationsRoutes);
app.use('/api/portal', patientPortalRoutes);
app.use('/api/ips', ipsRoutes);
app.use('/api/clinical-alerts', clinicalAlertsRoutes);
app.use('/api/record-corrections', recordCorrectionsRoutes);
app.use('/api/calendar/google', googleCalendarRoutes);
app.use('/api/virtual-consultations', virtualConsultationsRoutes);
app.use('/api/rpm', rpmRoutes);
app.use('/api/requests-requisitions', requestsRequisitionsRoutes);
app.use('/api/hmis', hmisRoutes);
app.use('/api/blood-bank', bloodBankRoutes);
app.use('/api/feedback', feedbackRoutes);

app.use(notFoundHandler);
app.use(errorHandler);

module.exports = app;
