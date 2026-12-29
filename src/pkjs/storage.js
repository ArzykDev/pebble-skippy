// What the app keeps on the phone, as JSON in its localStorage.
function read(name) {
  try {
    return JSON.parse(localStorage.getItem(name) || 'null');
  } catch (error) {
    return null;
  }
}

function write(name, value) {
  try {
    localStorage.setItem(name, JSON.stringify(value));
    return true;
  } catch (error) {
    console.log(`Could not store "${name}"`);
    return false;
  }
}

module.exports = { read, write };
