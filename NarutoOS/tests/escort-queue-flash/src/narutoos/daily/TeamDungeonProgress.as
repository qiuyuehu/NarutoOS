package narutoos.daily
{
    public final class TeamDungeonProgress
    {
        public static var handoff:Boolean = true;
        public static function completed():int { return -1; }
        public static function canHandoff(application:Object):Boolean { return handoff; }
    }
}
