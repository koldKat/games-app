export function ratingStars(value) {
  return Array.from({ length: 5 }, (_, index) => {
    const position = index + 1;
    return `<i class="rating-star ${value >= position ? 'on' : value >= position - 0.5 ? 'half' : ''}" aria-hidden="true">★</i>`;
  }).join('');
}
