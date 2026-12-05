/**
 * Partner enquiries: public submission + admin management.
 */
const { PartnerEnquiry } = require('../models');
const AppError = require('../utils/AppError');
const notify = require('../services/notify.service');

const view = (e) => ({
  id: e._id,
  name: e.name,
  organisation: e.organisation,
  email: e.email,
  status: e.status,
  notes: e.notes || '',
  createdAt: e.createdAt
});

// POST /api/partners  { name, organisation, email }
exports.submit = async (req, res) => {
  const { name, organisation, email } = req.body;
  const enquiry = await PartnerEnquiry.create({ name, organisation, email });
  console.log(`[partner] new enquiry from ${enquiry.organisation} <${enquiry.email}>`);
  notify.adminPartnerEnquiry(enquiry);
  res.status(201).json({
    ok: true,
    enquiry: view(enquiry),
    message: `Thanks, ${name.split(' ')[0]} — our partnerships team will contact you soon.`
  });
};

// GET /api/admin/partners?status=
exports.listAdmin = async (req, res) => {
  const filter = {};
  if (req.query.status) filter.status = req.query.status;
  const items = await PartnerEnquiry.find(filter).sort({ createdAt: -1 }).limit(100);
  res.json({ enquiries: items.map(view) });
};

// PATCH /api/admin/partners/:id  { status?, notes? }
exports.updateAdmin = async (req, res) => {
  const enquiry = await PartnerEnquiry.findById(req.params.id);
  if (!enquiry) throw new AppError(404, 'Partner enquiry not found.', 'ENQUIRY_NOT_FOUND');
  if (req.body.status !== undefined) enquiry.status = req.body.status;
  if (req.body.notes !== undefined) enquiry.notes = req.body.notes;
  await enquiry.save();
  res.json({ enquiry: view(enquiry) });
};
