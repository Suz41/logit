window.Logit = window.Logit || {};

Logit.PosterCycle = {
  _timer: null,

  start(movies, showName) {
    var posterBg = document.getElementById('posterBg');
    if (!posterBg || !movies || movies.length === 0) return;

    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }

    var withPoster = movies.filter(function (m) {
      return m.sp;
    });
    if (withPoster.length === 0) return;

    var nameLabel = null;
    if (showName) {
      var existingLabel = document.querySelector('.posterBgName');
      if (existingLabel) existingLabel.remove();
      nameLabel = document.createElement('div');
      nameLabel.className = 'posterBgName';
      nameLabel.innerHTML =
        '<span class="posterBgTitle"></span><span class="posterBgMeta"></span>';
      posterBg.parentNode.insertBefore(nameLabel, posterBg.nextSibling);
    }

    function cycle() {
      if (typeof document !== 'undefined' && document.hidden) return;
      var random = withPoster[Math.floor(Math.random() * withPoster.length)];
      var bgUrl = Logit.Utils.img(random.sp, 'w185');
      posterBg.style.backgroundImage = 'url(' + bgUrl + ')';
      posterBg.classList.add('active');
      if (nameLabel) {
        nameLabel.querySelector('.posterBgTitle').textContent = random.t || '';
        var meta = [
          random.yr,
          random.dr,
          random.r ? random.r + '/5' : '',
          random.d
        ]
          .filter(Boolean)
          .join(' · ');
        nameLabel.querySelector('.posterBgMeta').textContent = meta;
        nameLabel.classList.add('active');
      }
    }

    cycle();
    this._timer = setInterval(cycle, 20000);
  }
};
