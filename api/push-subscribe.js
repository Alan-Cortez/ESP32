const { handleApiRequest } = require('../lib/handler');

module.exports = async (req, res) => {
  await handleApiRequest(req, res, '/api/push-subscribe');
};
