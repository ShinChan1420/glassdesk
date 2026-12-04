// Calendar dates as this computer sees them.
class Dates {
  // YYYY-MM-DD in local time (not UTC, which is still yesterday in the morning east of Greenwich)
  static localDay(date = new Date()) { return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`; }
}

module.exports = Dates;
